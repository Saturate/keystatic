import type {
  KeystaticRequest,
  KeystaticResponse,
} from '../../api/internal-utils';

export interface ServerStorageProvider {
  readonly kind: string;

  handleRequest(
    req: KeystaticRequest,
    params: string[]
  ): Promise<KeystaticResponse | null>;

  validateConfig(): MissingConfigItem[];
}

export type MissingConfigItem = {
  key: string;
  envVar?: string;
  description: string;
};
