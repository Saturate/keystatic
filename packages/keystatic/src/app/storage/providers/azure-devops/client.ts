import { parse as parseCookie } from 'cookie';
import type { ClientStorageProvider, CommitError } from '../../provider';
import type {
  AuthToken,
  BranchInfo,
  CommitInput,
  CommitResult,
  RepoInfo,
  TreeEntry,
} from '../../types';
import { AdoApi, AdoApiError } from './api';
import type { AdoPushChange, AdoPushRequest } from './types';

export type AzureDevOpsClientConfig = {
  organization: string;
  project: string;
  repo: string;
};

export class AzureDevOpsClientProvider implements ClientStorageProvider {
  readonly kind = 'azure-devops' as const;
  private readonly config: AzureDevOpsClientConfig;
  private readonly api: AdoApi;
  // ADO items endpoint needs branch name, not tree SHA
  private treeShaToBranch = new Map<string, string>();

  constructor(config: AzureDevOpsClientConfig) {
    this.config = config;
    this.api = new AdoApi(config, () => this.requireToken());
  }

  // -- Auth --

  async getAuthToken(): Promise<AuthToken | null> {
    const sync = this.getSyncAuthToken();
    if (sync) return sync;
    try {
      const res = await fetch('/api/keystatic/azure-devops/refresh-token', {
        method: 'POST',
      });
      if (res.status === 200) return this.getSyncAuthToken();
    } catch {}
    return null;
  }

  getSyncAuthToken(): AuthToken | null {
    if (typeof document === 'undefined') return null;
    const cookies = parseCookie(document.cookie);
    const token = cookies['keystatic-ado-access-token'];
    return token ? { accessToken: token } : null;
  }

  isAuthenticated(): boolean {
    return this.getSyncAuthToken() !== null;
  }

  getLoginUrl(from: string): string {
    return `/api/keystatic/azure-devops/login?from=${encodeURIComponent(from)}`;
  }

  getLogoutUrl(): string {
    return '/api/keystatic/azure-devops/logout';
  }

  private async requireToken(): Promise<string> {
    const auth = await this.getAuthToken();
    if (!auth) throw new Error('Not authenticated with Azure DevOps');
    return auth.accessToken;
  }

  // -- Branches --

  supportsBranches(): boolean {
    return true;
  }

  async listBranches(): Promise<Map<string, BranchInfo>> {
    const refs = await this.api.listRefs('heads/');
    const branches = new Map<string, BranchInfo>();
    for (const ref of refs.value) {
      const name = ref.name.replace(/^refs\/heads\//, '');
      branches.set(name, {
        id: ref.objectId,
        commitSha: ref.objectId,
        treeSha: '',
      });
    }
    return branches;
  }

  async createBranch(
    name: string,
    fromCommitSha: string
  ): Promise<BranchInfo> {
    const result = await this.api.createRef(name, fromCommitSha);
    const created = result.value[0];
    if (!created) throw new Error('Failed to create branch');
    return {
      id: created.objectId,
      commitSha: created.objectId,
      treeSha: '',
    };
  }

  // -- Tree / Blob --

  registerTreeShaToBranch(treeSha: string, branch: string): void {
    this.treeShaToBranch.set(treeSha, branch);
  }

  async getTree(sha: string): Promise<TreeEntry[]> {
    const branch = this.treeShaToBranch.get(sha) ?? sha;
    const items = await this.api.getItems(branch);
    return items.value
      .filter((item) => item.gitObjectType === 'blob')
      .map((item) => ({
        path: item.path.replace(/^\//, ''),
        mode: '100644',
        type: 'blob' as const,
        sha: item.objectId,
      }));
  }

  async getBlob(sha: string): Promise<Uint8Array> {
    return this.api.getBlob(sha);
  }

  // -- Commits --

  async createCommit(
    input: CommitInput
  ): Promise<CommitResult | CommitError> {
    const changes: AdoPushChange[] = [];

    for (const addition of input.fileChanges.additions) {
      changes.push({
        changeType: 'add',
        item: { path: `/${addition.path}` },
        newContent: {
          content: addition.contents,
          contentType: 'base64encoded',
        },
      });
    }
    for (const deletion of input.fileChanges.deletions) {
      changes.push({
        changeType: 'delete',
        item: { path: `/${deletion.path}` },
      });
    }

    const pushRequest: AdoPushRequest = {
      refUpdates: [
        {
          name: `refs/heads/${input.branch}`,
          oldObjectId: input.expectedHeadOid,
        },
      ],
      commits: [{ comment: input.message.headline, changes }],
    };

    try {
      const result = await this.api.createPush(pushRequest);
      const commit = result.commits[0];
      const refUpdate = result.refUpdates[0];
      return {
        commitSha: commit?.commitId ?? refUpdate?.newObjectId ?? '',
        treeSha: commit?.treeId ?? '',
      };
    } catch (err) {
      if (err instanceof AdoApiError) {
        if (err.isBranchProtection) {
          return {
            kind: 'BRANCH_PROTECTION',
            message: 'Changes must be made via pull request to this branch.',
          };
        }
        if (err.isConflict) {
          return {
            kind: 'STALE_DATA',
            message: 'Branch has been updated since you started editing.',
          };
        }
        if (err.isUnauthorized) {
          return { kind: 'FORBIDDEN', message: 'Not authorized to push.' };
        }
      }
      return {
        kind: 'ERROR',
        error: err instanceof Error ? err : new Error(String(err)),
      };
    }
  }

  // -- Repo info --

  async getRepoInfo(): Promise<RepoInfo | null> {
    try {
      const repo = await this.api.getRepository();
      return {
        id: repo.id,
        defaultBranch: repo.defaultBranch.replace(/^refs\/heads\//, ''),
        isPrivate: true,
        owner: this.config.organization,
        name: repo.name,
        hasWritePermission: true,
        upstream: { owner: this.config.organization, name: repo.name },
      };
    } catch {
      return null;
    }
  }
}
