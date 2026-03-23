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

type RepoSlug = { owner: string; name: string };

export type GitHubClientConfig = {
  repo: RepoSlug;
  apiUrl?: string;
};

const WRITE_PERMISSIONS = new Set(['WRITE', 'ADMIN', 'MAINTAIN']);

export class GitHubClientProvider implements ClientStorageProvider {
  readonly kind = 'github' as const;
  private readonly repo: RepoSlug;
  private readonly apiUrl: string;

  constructor(config: GitHubClientConfig) {
    this.repo = config.repo;
    this.apiUrl = config.apiUrl ?? 'https://api.github.com';
  }

  // -- Auth --

  async getAuthToken(): Promise<AuthToken | null> {
    const sync = this.getSyncAuthToken();
    if (sync) return sync;
    try {
      const res = await fetch('/api/keystatic/github/refresh-token', {
        method: 'POST',
      });
      if (res.status === 200) {
        return this.getSyncAuthToken();
      }
    } catch {}
    return null;
  }

  getSyncAuthToken(): AuthToken | null {
    if (typeof document === 'undefined') return null;
    const cookies = parseCookie(document.cookie);
    const token = cookies['keystatic-gh-access-token'];
    return token ? { accessToken: token } : null;
  }

  isAuthenticated(): boolean {
    return this.getSyncAuthToken() !== null;
  }

  getLoginUrl(from: string): string {
    return `/api/keystatic/github/login?from=${encodeURIComponent(from)}`;
  }

  getLogoutUrl(): string {
    return '/api/keystatic/github/logout';
  }

  // -- Branches --

  supportsBranches(): boolean {
    return true;
  }

  async listBranches(): Promise<Map<string, BranchInfo>> {
    const branches = new Map<string, BranchInfo>();

    const addRefs = (nodes: RefNode[]) => {
      for (const ref of nodes) {
        if (ref?.target?.__typename === 'Commit') {
          branches.set(ref.name, {
            id: ref.id,
            commitSha: ref.target.oid,
            treeSha: ref.target.tree.oid,
          });
        }
      }
    };

    const initial = await this.graphql<RefsQueryResult>(
      APP_SHELL_REFS_QUERY,
      { owner: this.repo.owner, name: this.repo.name }
    );
    addRefs(initial.repository?.refs?.nodes ?? []);

    let pageInfo = initial.repository?.refs?.pageInfo;
    while (pageInfo?.hasNextPage) {
      const more = await this.graphql<RefsQueryResult>(
        FETCH_MORE_REFS_QUERY,
        { owner: this.repo.owner, name: this.repo.name, after: pageInfo.endCursor }
      );
      addRefs(more.repository?.refs?.nodes ?? []);
      pageInfo = more.repository?.refs?.pageInfo;
    }

    return branches;
  }

  async createBranch(
    name: string,
    fromCommitSha: string,
    repositoryId: string
  ): Promise<BranchInfo> {
    const result = await this.graphql<CreateRefResult>(CREATE_REF_MUTATION, {
      input: {
        name: `refs/heads/${name}`,
        oid: fromCommitSha,
        repositoryId,
      },
    });

    const ref = result.createRef?.ref;
    if (!ref?.target) throw new Error('Failed to create branch');

    return {
      id: ref.id,
      commitSha: ref.target.oid,
      treeSha: ref.target.__typename === 'Commit' ? ref.target.tree.oid : '',
    };
  }

  // -- Tree / Blob --

  async getTree(sha: string): Promise<TreeEntry[]> {
    const token = await this.requireToken();
    const res = await fetch(
      `${this.apiUrl}/repos/${this.repo.owner}/${this.repo.name}/git/trees/${sha}?recursive=1`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) throw new Error(`Failed to fetch tree: ${res.status}`);
    const data: { tree: (TreeEntry & { url: string; size?: number })[] } =
      await res.json();
    return data.tree.map(({ url: _, size: _s, ...entry }) => entry);
  }

  async getBlob(sha: string): Promise<Uint8Array> {
    const token = await this.requireToken();
    const res = await fetch(
      `${this.apiUrl}/repos/${this.repo.owner}/${this.repo.name}/git/blobs/${sha}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.raw',
        },
      }
    );
    if (!res.ok) throw new Error(`Failed to fetch blob: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  // -- Commits --

  async createCommit(
    input: CommitInput
  ): Promise<CommitResult | CommitError> {
    const result = await this.graphqlRaw<CreateCommitResult>(
      CREATE_COMMIT_MUTATION,
      {
        input: {
          branch: {
            repositoryNameWithOwner: `${this.repo.owner}/${this.repo.name}`,
            branchName: input.branch,
          },
          expectedHeadOid: input.expectedHeadOid,
          message: input.message,
          fileChanges: input.fileChanges,
        },
      }
    );

    if (result.errors?.length) {
      const err = result.errors[0];
      const errType =
        (err.extensions as Record<string, unknown>)?.type ??
        (err as unknown as Record<string, unknown>).type;

      if (errType === 'BRANCH_PROTECTION_RULE_VIOLATION') {
        return {
          kind: 'BRANCH_PROTECTION',
          message:
            'Changes must be made via pull request to this branch. Create a new branch to save changes.',
        };
      }
      if (errType === 'STALE_DATA') {
        return { kind: 'STALE_DATA', message: 'Branch has been updated' };
      }
      if (
        errType === 'FORBIDDEN' &&
        err.message === 'Resource not accessible by integration'
      ) {
        return {
          kind: 'FORBIDDEN',
          message: `The GitHub App is unable to commit to ${this.repo.owner}/${this.repo.name}`,
        };
      }
      return { kind: 'ERROR', error: new Error(err.message) };
    }

    const target = result.data?.createCommitOnBranch?.ref?.target;
    if (!target) {
      return { kind: 'ERROR', error: new Error('Failed to create commit') };
    }

    return {
      commitSha: target.oid,
      treeSha: target.tree?.oid ?? '',
    };
  }

  // -- Repo info --

  async getRepoInfo(): Promise<RepoInfo | null> {
    const data = await this.graphql<AppShellResult>(APP_SHELL_QUERY, {
      owner: this.repo.owner,
      name: this.repo.name,
    });

    let repo = data.repository;
    if (!repo?.defaultBranchRef?.name) return null;

    // If user doesn't have write permission, check for fork
    if (
      repo.viewerPermission &&
      !WRITE_PERMISSIONS.has(repo.viewerPermission) &&
      repo.forks?.nodes?.[0]
    ) {
      repo = repo.forks.nodes[0];
    }

    return {
      id: repo.id,
      defaultBranch: repo.defaultBranchRef!.name,
      isPrivate: repo.isPrivate,
      owner: repo.owner.login,
      name: repo.name,
      hasWritePermission:
        !!repo.viewerPermission &&
        WRITE_PERMISSIONS.has(repo.viewerPermission),
      upstream: {
        owner: data.repository!.owner.login,
        name: data.repository!.name,
      },
    };
  }

  /** Fetch current ref target for a branch — used for stale data recovery */
  async getRefCommitSha(branch: string): Promise<string | null> {
    const data = await this.graphql<FetchRefResult>(FETCH_REF_QUERY, {
      owner: this.repo.owner,
      name: this.repo.name,
      ref: `refs/heads/${branch}`,
    });
    return data.repository?.ref?.target?.oid ?? null;
  }

  // -- Internal --

  private async requireToken(): Promise<string> {
    const auth = await this.getAuthToken();
    if (!auth) throw new Error('Not authenticated');
    return auth.accessToken;
  }

  private async graphql<T>(
    query: string,
    variables: Record<string, unknown>
  ): Promise<T> {
    const result = await this.graphqlRaw<T>(query, variables);
    if (result.errors?.length) {
      throw new Error(result.errors[0].message);
    }
    return result.data!;
  }

  private async graphqlRaw<T>(
    query: string,
    variables: Record<string, unknown>
  ): Promise<GraphQLResponse<T>> {
    const token = await this.requireToken();
    const res = await fetch(`${this.apiUrl}/graphql`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`GraphQL request failed: ${res.status}`);
    return res.json();
  }
}

// -- GraphQL types --

type GraphQLResponse<T> = {
  data?: T;
  errors?: Array<{ message: string; extensions?: Record<string, unknown> }>;
};

type RefNode = {
  id: string;
  name: string;
  target: {
    __typename: string;
    oid: string;
    tree: { oid: string };
  } | null;
} | null;

type RefsQueryResult = {
  repository: {
    refs: {
      nodes: RefNode[];
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
    } | null;
  } | null;
};

type AppShellResult = {
  repository: {
    id: string;
    isPrivate: boolean;
    owner: { login: string };
    name: string;
    defaultBranchRef: { name: string } | null;
    viewerPermission: string | null;
    refs: {
      nodes: RefNode[];
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
    } | null;
    forks?: {
      nodes: AppShellResult['repository'][];
    };
  } | null;
  viewer?: { login: string; name: string; avatarUrl: string };
};

type CreateRefResult = {
  createRef: {
    ref: RefNode;
  } | null;
};

type CreateCommitResult = {
  createCommitOnBranch: {
    ref: {
      target: { oid: string; tree?: { oid: string } } | null;
    } | null;
  } | null;
};

type FetchRefResult = {
  repository: {
    ref: {
      target: { oid: string } | null;
    } | null;
  } | null;
};

// -- Queries --

const REF_FIELDS = `
  id
  name
  target {
    __typename
    id
    oid
    ... on Commit { tree { id oid } }
  }
`;

const APP_SHELL_REFS_QUERY = `
  query AppShellRefs($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      id
      refs(refPrefix: "refs/heads/", first: 100) {
        nodes { ${REF_FIELDS} }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

const APP_SHELL_QUERY = `
  query AppShell($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      id
      isPrivate
      owner { id login }
      name
      defaultBranchRef { id name }
      viewerPermission
      refs(refPrefix: "refs/heads/", first: 100) {
        nodes { ${REF_FIELDS} }
        pageInfo { hasNextPage endCursor }
      }
      forks(affiliations: [OWNER], first: 1) {
        nodes {
          id
          isPrivate
          owner { id login }
          name
          defaultBranchRef { id name }
          viewerPermission
          refs(refPrefix: "refs/heads/", first: 100) {
            nodes { ${REF_FIELDS} }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    }
    viewer { id login name avatarUrl }
  }
`;

const FETCH_MORE_REFS_QUERY = `
  query FetchMoreRefs($owner: String!, $name: String!, $after: String) {
    repository(owner: $owner, name: $name) {
      refs(refPrefix: "refs/heads/", first: 100, after: $after) {
        nodes { ${REF_FIELDS} }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

const FETCH_REF_QUERY = `
  query FetchRef($owner: String!, $name: String!, $ref: String!) {
    repository(owner: $owner, name: $name) {
      ref(qualifiedName: $ref) {
        target { id oid }
      }
    }
  }
`;

const CREATE_REF_MUTATION = `
  mutation CreateBranch($input: CreateRefInput!) {
    createRef(input: $input) {
      ref { ${REF_FIELDS} }
    }
  }
`;

const CREATE_COMMIT_MUTATION = `
  mutation CreateCommit($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) {
      ref {
        id
        target {
          id
          oid
          ... on Commit { tree { id oid } }
        }
      }
    }
  }
`;
