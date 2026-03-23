import type {
  AdoItemsResponse,
  AdoPushRequest,
  AdoPushResponse,
  AdoRefsResponse,
  AdoRepositoryResponse,
} from './types';

const API_VERSION = '7.1';

type AdoApiConfig = {
  organization: string;
  project: string;
  repo: string;
};

function repoUrl(config: AdoApiConfig): string {
  return `https://dev.azure.com/${config.organization}/${config.project}/_apis/git/repositories/${config.repo}`;
}

function withVersion(url: string, extra?: Record<string, string>): string {
  const u = new URL(url);
  u.searchParams.set('api-version', API_VERSION);
  if (extra) {
    for (const [key, val] of Object.entries(extra)) {
      u.searchParams.set(key, val);
    }
  }
  return u.toString();
}

/**
 * Typed fetch helpers for Azure DevOps REST API.
 * All methods require a Bearer token.
 */
export class AdoApi {
  private readonly config: AdoApiConfig;
  private readonly getToken: () => Promise<string>;

  constructor(config: AdoApiConfig, getToken: () => Promise<string>) {
    this.config = config;
    this.getToken = getToken;
  }

  private async headers(): Promise<HeadersInit> {
    const token = await this.getToken();
    return {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
  }

  private async get<T>(url: string): Promise<T> {
    const res = await fetch(url, { headers: await this.headers() });
    if (!res.ok) {
      throw new AdoApiError(res.status, await res.text(), url);
    }
    return res.json() as Promise<T>;
  }

  private async post<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, {
      method: 'POST',
      headers: await this.headers(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new AdoApiError(res.status, await res.text(), url);
    }
    return res.json() as Promise<T>;
  }

  // -- Refs (branches) --

  async listRefs(filter = 'heads/'): Promise<AdoRefsResponse> {
    const url = withVersion(`${repoUrl(this.config)}/refs`, {
      filter,
    });
    return this.get<AdoRefsResponse>(url);
  }

  async createRef(
    name: string,
    newObjectId: string
  ): Promise<AdoRefsResponse> {
    const url = withVersion(`${repoUrl(this.config)}/refs`);
    const ZERO_SHA = '0000000000000000000000000000000000000000';
    return this.post<AdoRefsResponse>(url, [
      { name: `refs/heads/${name}`, oldObjectId: ZERO_SHA, newObjectId },
    ]);
  }

  // -- Items (tree) --

  /**
   * Get recursive tree items for a branch.
   * ADO returns paths with leading `/` — we strip them to match git convention.
   * Handles pagination via continuation token.
   */
  async getItems(branch: string): Promise<AdoItemsResponse> {
    const allItems: AdoItemsResponse['value'] = [];
    let continuationToken: string | null = null;

    do {
      const params: Record<string, string> = {
        recursionLevel: 'Full',
        'versionDescriptor.version': branch,
        'versionDescriptor.versionType': 'branch',
      };
      if (continuationToken) {
        params['$continuationToken'] = continuationToken;
      }

      const url = withVersion(
        `${repoUrl(this.config)}/items`,
        params
      );

      const res = await fetch(url, { headers: await this.headers() });
      if (!res.ok) {
        throw new AdoApiError(res.status, await res.text(), url);
      }

      // ADO sends continuation token in response header
      continuationToken =
        res.headers.get('x-ms-continuationtoken') ?? null;

      const data: AdoItemsResponse = await res.json();
      allItems.push(...data.value);
    } while (continuationToken);

    return { value: allItems, count: allItems.length };
  }

  // -- Blobs --

  async getBlob(sha: string): Promise<Uint8Array> {
    const url = withVersion(
      `${repoUrl(this.config)}/blobs/${sha}`,
      { $format: 'octetstream' }
    );
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${await this.getToken()}`,
      },
    });
    if (!res.ok) {
      throw new AdoApiError(res.status, await res.text(), url);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  // -- Pushes (commits) --

  async createPush(push: AdoPushRequest): Promise<AdoPushResponse> {
    const url = withVersion(`${repoUrl(this.config)}/pushes`);
    return this.post<AdoPushResponse>(url, push);
  }

  // -- Repository metadata --

  async getRepository(): Promise<AdoRepositoryResponse> {
    const url = withVersion(repoUrl(this.config));
    return this.get<AdoRepositoryResponse>(url);
  }

  // -- Ref commit lookup --

  async getRefCommit(branch: string): Promise<string | null> {
    const refs = await this.listRefs(`heads/${branch}`);
    const ref = refs.value.find(
      (r) => r.name === `refs/heads/${branch}`
    );
    return ref?.objectId ?? null;
  }
}

export class AdoApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
    public readonly url: string
  ) {
    super(`ADO API ${status}: ${body.slice(0, 200)}`);
    this.name = 'AdoApiError';
  }

  get isUnauthorized(): boolean {
    return this.status === 401 || this.status === 403;
  }

  get isBranchProtection(): boolean {
    // ADO returns 403 with TF402455 for protected branch push rejections
    return this.status === 403 && this.body.includes('TF402455');
  }

  get isConflict(): boolean {
    return this.status === 409;
  }
}
