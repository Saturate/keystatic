import type { Config } from '../../config';
import type { ClientStorageProvider } from './provider';
import { parseRepoConfig } from '../repo-config';
import { LocalClientProvider } from './providers/local/client';
import { GitHubClientProvider } from './providers/github/client';
import { AzureDevOpsClientProvider } from './providers/azure-devops/client';

export function createClientStorageProvider(
  config: Config
): ClientStorageProvider {
  switch (config.storage.kind) {
    case 'local':
      return new LocalClientProvider();
    case 'github': {
      const repo = parseRepoConfig(config.storage.repo);
      return new GitHubClientProvider({ repo });
    }
    case 'cloud': {
      // Cloud uses same GitHub GraphQL but via Keystatic Cloud proxy
      const repo = { owner: 'repo-owner', name: 'repo-name' };
      return new GitHubClientProvider({
        repo,
        apiUrl: 'https://keystatic.cloud/api/v1/github',
      });
    }
    case 'azure-devops':
      return new AzureDevOpsClientProvider({
        organization: config.storage.organization,
        project: config.storage.project,
        repo: config.storage.repo,
      });
  }
}
