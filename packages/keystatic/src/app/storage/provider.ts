import type {
  AuthToken,
  BranchInfo,
  CommitInput,
  CommitResult,
  RepoInfo,
  TreeEntry,
} from './types';
import type { Config } from '../../config';

export interface ClientStorageProvider {
  readonly kind: Config['storage']['kind'];

  // Auth
  getAuthToken(): Promise<AuthToken | null>;
  getSyncAuthToken(): AuthToken | null;
  isAuthenticated(): boolean;
  getLoginUrl(from: string): string;
  getLogoutUrl(): string;

  // Branches
  listBranches(): Promise<Map<string, BranchInfo>>;
  createBranch(name: string, fromCommitSha: string, repositoryId: string): Promise<BranchInfo>;
  supportsBranches(): boolean;

  // Tree / Blob
  getTree(sha: string): Promise<TreeEntry[]>;
  getBlob(sha: string): Promise<Uint8Array>;

  // Commits
  createCommit(input: CommitInput): Promise<CommitResult | CommitError>;

  // Repo info
  getRepoInfo(): Promise<RepoInfo | null>;
}

export type CommitError =
  | { kind: 'BRANCH_PROTECTION'; message: string }
  | { kind: 'STALE_DATA'; message: string }
  | { kind: 'FORBIDDEN'; message: string }
  | { kind: 'ERROR'; error: Error };

export function isCommitError(
  result: CommitResult | CommitError
): result is CommitError {
  return 'kind' in result;
}
