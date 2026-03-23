import * as cookie from 'cookie';
import type {
  ServerStorageProvider,
  MissingConfigItem,
} from '../../server-provider';
import type {
  KeystaticRequest,
  KeystaticResponse,
} from '../../../../api/internal-utils';
import { redirect } from '../../../../api/internal-utils';
import type { AdoTokenResponse } from './types';

const COOKIE_ACCESS = 'keystatic-ado-access-token';
const COOKIE_REFRESH = 'keystatic-ado-refresh-token';

function tryEnv(name: string): string | undefined {
  try {
    return process.env[name];
  } catch {
    return undefined;
  }
}

export type AzureDevOpsServerConfig = {
  tenantId: string;
  clientId?: string;
};

export class AzureDevOpsServerProvider implements ServerStorageProvider {
  readonly kind = 'azure-devops' as const;
  private readonly tenantId: string;
  private readonly _clientId?: string;

  constructor(config: AzureDevOpsServerConfig) {
    this.tenantId = config.tenantId;
    this._clientId = config.clientId;
  }

  async handleRequest(
    req: KeystaticRequest,
    params: string[]
  ): Promise<KeystaticResponse | null> {
    const joined = params.join('/');
    switch (joined) {
      case 'azure-devops/login':
        return this.handleLogin(req);
      case 'azure-devops/callback':
        return this.handleCallback(req);
      case 'azure-devops/refresh-token':
        return this.handleRefreshToken(req);
      case 'azure-devops/logout':
        return this.handleLogout();
      default:
        return null;
    }
  }

  validateConfig(): MissingConfigItem[] {
    const missing: MissingConfigItem[] = [];
    if (!this.clientId) {
      missing.push({
        key: 'clientId',
        envVar: 'KEYSTATIC_ADO_CLIENT_ID',
        description: 'Entra ID application (client) ID',
      });
    }
    if (!this.clientSecret) {
      missing.push({
        key: 'clientSecret',
        envVar: 'KEYSTATIC_ADO_CLIENT_SECRET',
        description: 'Entra ID client secret',
      });
    }
    if (!tryEnv('KEYSTATIC_SECRET')) {
      missing.push({
        key: 'secret',
        envVar: 'KEYSTATIC_SECRET',
        description: 'Encryption secret for refresh tokens',
      });
    }
    return missing;
  }

  // -- Route handlers --

  private handleLogin(req: KeystaticRequest): KeystaticResponse {
    const reqUrl = new URL(req.url);
    const from = reqUrl.searchParams.get('from') ?? '/';
    const clientId = this.clientId;
    if (!clientId) {
      return { status: 500, body: 'Missing KEYSTATIC_ADO_CLIENT_ID' };
    }

    const redirectUri = `${reqUrl.origin}/api/keystatic/azure-devops/callback`;
    const authUrl = new URL(
      `https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/authorize`
    );
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('redirect_uri', redirectUri);
    // ADO scope for code read/write + offline_access for refresh tokens
    authUrl.searchParams.set(
      'scope',
      '499b84ac-1321-427f-aa17-267ca6975798/vso.code_write offline_access'
    );
    authUrl.searchParams.set('state', from);

    return redirect(authUrl.toString());
  }

  private async handleCallback(
    req: KeystaticRequest
  ): Promise<KeystaticResponse> {
    const reqUrl = new URL(req.url);
    const code = reqUrl.searchParams.get('code');
    const error = reqUrl.searchParams.get('error_description');
    const state = reqUrl.searchParams.get('state') ?? '/';

    if (error) return { status: 400, body: `Entra ID error: ${error}` };
    if (!code) return { status: 400, body: 'Missing authorization code' };

    const clientId = this.clientId;
    const clientSecret = this.clientSecret;
    if (!clientId || !clientSecret) {
      return { status: 500, body: 'Missing ADO OAuth configuration' };
    }

    const tokenUrl = `https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/token`;
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: `${reqUrl.origin}/api/keystatic/azure-devops/callback`,
      grant_type: 'authorization_code',
    });

    const tokenRes = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!tokenRes.ok) {
      const text = await tokenRes.text();
      return { status: 401, body: `Token exchange failed: ${text.slice(0, 200)}` };
    }

    const tokenData: AdoTokenResponse = await tokenRes.json();
    const cookies = this.buildTokenCookies(tokenData);
    return redirect(`/keystatic${state !== '/' ? `/${state}` : ''}`, cookies);
  }

  private async handleRefreshToken(
    req: KeystaticRequest
  ): Promise<KeystaticResponse> {
    const refreshToken = this.extractCookie(req, COOKIE_REFRESH);
    if (!refreshToken) return { status: 401, body: 'No refresh token' };

    const clientId = this.clientId;
    const clientSecret = this.clientSecret;
    if (!clientId || !clientSecret) {
      return { status: 500, body: 'Missing ADO OAuth configuration' };
    }

    const tokenUrl = `https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/token`;
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    const tokenRes = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!tokenRes.ok) return { status: 401, body: 'Token refresh failed' };

    const tokenData: AdoTokenResponse = await tokenRes.json();
    return { status: 200, headers: this.buildTokenCookies(tokenData), body: '' };
  }

  private handleLogout(): KeystaticResponse {
    return redirect('/keystatic', [
      ['Set-Cookie', this.expiredCookie(COOKIE_ACCESS)],
      ['Set-Cookie', this.expiredCookie(COOKIE_REFRESH)],
    ]);
  }

  // -- Helpers --

  private get clientId(): string | undefined {
    return this._clientId ?? tryEnv('KEYSTATIC_ADO_CLIENT_ID');
  }

  private get clientSecret(): string | undefined {
    return tryEnv('KEYSTATIC_ADO_CLIENT_SECRET');
  }

  private buildTokenCookies(
    tokenData: AdoTokenResponse
  ): [string, string][] {
    const isProd = tryEnv('NODE_ENV') === 'production';
    const headers: [string, string][] = [
      [
        'Set-Cookie',
        cookie.serialize(COOKIE_ACCESS, tokenData.access_token, {
          sameSite: 'lax',
          secure: isProd,
          maxAge: tokenData.expires_in,
          expires: new Date(Date.now() + tokenData.expires_in * 1000),
          path: '/',
        }),
      ],
    ];
    if (tokenData.refresh_token) {
      headers.push([
        'Set-Cookie',
        cookie.serialize(COOKIE_REFRESH, tokenData.refresh_token, {
          sameSite: 'lax',
          secure: isProd,
          httpOnly: true,
          maxAge: 60 * 60 * 24,
          expires: new Date(Date.now() + 60 * 60 * 24 * 1000),
          path: '/',
        }),
      ]);
    }
    return headers;
  }

  private extractCookie(req: KeystaticRequest, name: string): string | null {
    const cookies = cookie.parse(req.headers.get('cookie') ?? '');
    return cookies[name] ?? null;
  }

  private expiredCookie(name: string): string {
    return cookie.serialize(name, '', {
      secure: tryEnv('NODE_ENV') === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
      expires: new Date(),
    });
  }
}
