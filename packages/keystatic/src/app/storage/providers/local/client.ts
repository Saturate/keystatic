import type { ClientStorageProvider, CommitError } from '../../provider';
import type {
  AuthToken,
  BranchInfo,
  CommitInput,
  CommitResult,
  RepoInfo,
  TreeEntry,
} from '../../types';

export class LocalClientProvider implements ClientStorageProvider {
  readonly kind = 'local' as const;

  async getAuthToken(): Promise<AuthToken | null> {
    return null;
  }
  getSyncAuthToken(): AuthToken | null {
    return null;
  }
  isAuthenticated(): boolean {
    return true;
  }
  getLoginUrl(): string {
    return '/keystatic';
  }
  getLogoutUrl(): string {
    return '/keystatic';
  }

  supportsBranches(): boolean {
    return false;
  }
  async listBranches(): Promise<Map<string, BranchInfo>> {
    return new Map();
  }
  async createBranch(): Promise<BranchInfo> {
    throw new Error('Local storage does not support branches');
  }

  async getTree(_sha: string): Promise<TreeEntry[]> {
    const res = await fetch('/api/keystatic/tree', {
      headers: { 'no-cors': '1' },
    });
    if (!res.ok) throw new Error(`Failed to fetch tree: ${res.status}`);
    return res.json();
  }

  async getBlob(sha: string): Promise<Uint8Array> {
    const res = await fetch(`/api/keystatic/blob/${sha}`, {
      headers: { 'no-cors': '1' },
    });
    if (!res.ok) throw new Error(`Failed to fetch blob: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async createCommit(
    input: CommitInput
  ): Promise<CommitResult | CommitError> {
    const res = await fetch('/api/keystatic/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'no-cors': '1' },
      body: JSON.stringify({
        additions: input.fileChanges.additions,
        deletions: input.fileChanges.deletions,
      }),
    });
    if (!res.ok) {
      return { kind: 'ERROR', error: new Error(await res.text()) };
    }
    const entries: TreeEntry[] = await res.json();
    return { commitSha: 'local', treeSha: entries[0]?.sha ?? '' };
  }

  async getRepoInfo(): Promise<RepoInfo | null> {
    return null;
  }
}
