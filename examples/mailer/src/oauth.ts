// MAILER_OAUTH: the mailer as its own OAuth 2.1 authorization server, a test
// double for an MCP server that takes only OAuth (ADR-0034 §15). It consents
// at once with no page, keeps every grant in memory and forgets them when it
// restarts. Don't copy it into anything that guards real data.
import { randomBytes } from "node:crypto";
import express, { type Request, type Response, type Router } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { metadataHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/metadata.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import {
  createOAuthMetadata,
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthRouter,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

/** The scopes it grants. offline_access asks for a refresh token. */
export const SCOPES = ["mail", "offline_access"] as const;

/** How long a code lasts between the redirect and the token request. */
const CODE_TTL_MS = 60_000;
const CLIENT_PREFIX = "mailer-client.";

/**
 * What a token or revocation request asked for, as the request log records
 * it: the grant type, or "revoke" and the kind of token it named. Never a
 * value.
 */
export type OAuthKind =
  | "authorization_code"
  | "refresh_token"
  | "unsupported"
  | "revoke access_token"
  | "revoke refresh_token"
  | "revoke unknown";

export interface OAuthOptions {
  /** How long an access token lasts, in seconds (`MAILER_OAUTH_TTL`). */
  ttl: number;
  /** The clock, in milliseconds. Tests move it forward. */
  now?: () => number;
}

interface Code {
  clientId: string;
  challenge: string;
  redirectUri: string;
  scopes: string[];
  expiresAt: number;
}

interface Grant {
  clientId: string;
  scopes: string[];
  refreshToken: string;
  accessTokens: Set<string>;
}

interface Access {
  grant: Grant;
  expiresAt: number;
}

/**
 * Dynamic registration (RFC 7591) with no state: a client's redirect URIs
 * are encoded in its client_id. A registration therefore outlives a restart
 * while the grants don't, as at an authorization server that lost its
 * tokens: a refresh then gets invalid_grant, not invalid_client. Every
 * client is public, as the hub registers (PKCE, `none`).
 */
class Clients implements OAuthRegisteredClientsStore {
  getClient(clientId: string): OAuthClientInformationFull | undefined {
    if (!clientId.startsWith(CLIENT_PREFIX)) return undefined;
    let uris: unknown;
    try {
      const encoded = clientId.slice(CLIENT_PREFIX.length);
      uris = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    } catch {
      return undefined;
    }
    if (!isRedirectList(uris)) return undefined;
    return {
      client_id: clientId,
      redirect_uris: uris,
      token_endpoint_auth_method: "none",
    };
  }

  registerClient(
    client: Omit<
      OAuthClientInformationFull,
      "client_id" | "client_id_issued_at"
    >,
  ): OAuthClientInformationFull {
    if (!isRedirectList(client.redirect_uris)) {
      throw new InvalidClientMetadataError(
        "Each redirect URI must be https://, or http:// on a loopback host.",
      );
    }
    const encoded = Buffer.from(JSON.stringify(client.redirect_uris)).toString(
      "base64url",
    );
    const registered: OAuthClientInformationFull = {
      ...client,
      client_id: CLIENT_PREFIX + encoded,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      token_endpoint_auth_method: "none",
    };
    delete registered.client_secret;
    delete registered.client_secret_expires_at;
    return registered;
  }
}

function isRedirectList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((uri) => typeof uri === "string" && isRedirectUri(uri))
  );
}

/** https://, or http:// on a loopback host, with no fragment. */
function isRedirectUri(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.hash !== "") return false;
  if (url.protocol === "https:") return true;
  return (
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  );
}

/**
 * The in-memory authorization server behind the SDK's handlers: codes,
 * grants and tokens, all lost when the process ends.
 */
export class MailerAuth implements OAuthServerProvider {
  readonly clientsStore = new Clients();
  private readonly codes = new Map<string, Code>();
  private readonly refreshTokens = new Map<string, Grant>();
  private readonly accessTokens = new Map<string, Access>();
  private readonly ttl: number;
  private readonly now: () => number;

  /**
   * issuer is the authorization server's issuer, and resource the URL of
   * `/mcp`, the one resource it issues tokens for.
   */
  constructor(
    readonly issuer: URL,
    readonly resource: URL,
    options: OAuthOptions,
  ) {
    this.ttl = options.ttl;
    this.now = options.now ?? Date.now;
  }

  /**
   * Consents at once: no page, a 302 to the redirect URI with code, state
   * and iss (RFC 9207). The resource must be /mcp, and every scope known.
   */
  authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    this.checkResource(params.resource?.href);
    const scopes = (params.scopes ?? []).filter((scope) => scope !== "");
    const unknown = scopes.find((scope) => !isScope(scope));
    if (unknown !== undefined) {
      throw new InvalidScopeError(`Unknown scope ${unknown}.`);
    }
    const code = secret();
    this.codes.set(code, {
      clientId: client.client_id,
      challenge: params.codeChallenge,
      redirectUri: params.redirectUri,
      scopes,
      expiresAt: this.now() + CODE_TTL_MS,
    });
    const target = new URL(params.redirectUri);
    target.searchParams.set("code", code);
    if (params.state !== undefined)
      target.searchParams.set("state", params.state);
    target.searchParams.set("iss", this.issuer.href);
    res.redirect(302, target.href);
    return Promise.resolve();
  }

  challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
  ): Promise<string> {
    return Promise.resolve(this.liveCode(client, code).challenge);
  }

  /** Trades a code once. The SDK has already checked its PKCE verifier. */
  exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _verifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const found = this.liveCode(client, code);
    this.codes.delete(code);
    if (redirectUri !== undefined && redirectUri !== found.redirectUri) {
      throw new InvalidGrantError("redirect_uri is not the authorization's.");
    }
    this.checkResource(resource?.href);
    const grant: Grant = {
      clientId: client.client_id,
      scopes: found.scopes,
      refreshToken: secret(),
      accessTokens: new Set(),
    };
    this.refreshTokens.set(grant.refreshToken, grant);
    return Promise.resolve(this.issue(grant));
  }

  /** Rotates: the refresh token used is invalid from now on. */
  exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    const grant = this.refreshTokens.get(refreshToken);
    if (grant?.clientId !== client.client_id) {
      throw new InvalidGrantError("Unknown refresh token.");
    }
    this.checkResource(resource?.href);
    if (scopes?.some((scope) => !grant.scopes.includes(scope))) {
      throw new InvalidScopeError("A refresh can't widen the grant's scopes.");
    }
    this.refreshTokens.delete(refreshToken);
    grant.refreshToken = secret();
    this.refreshTokens.set(grant.refreshToken, grant);
    return Promise.resolve(this.issue(grant, scopes));
  }

  verifyAccessToken(token: string): Promise<AuthInfo> {
    const access = this.liveAccess(token);
    if (access === undefined) {
      throw new InvalidTokenError("Unknown or expired access token.");
    }
    return Promise.resolve({
      token,
      clientId: access.grant.clientId,
      scopes: access.grant.scopes,
      expiresAt: Math.floor(access.expiresAt / 1000),
      resource: this.resource,
    });
  }

  /**
   * RFC 7009. A refresh token takes its grant's access tokens with it; an
   * access token goes alone. A token it doesn't know, or another client's,
   * is ignored, and the answer is 200 either way.
   */
  revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    const grant = this.refreshTokens.get(request.token);
    if (grant?.clientId === client.client_id) {
      this.refreshTokens.delete(request.token);
      for (const token of grant.accessTokens) this.accessTokens.delete(token);
    }
    const access = this.accessTokens.get(request.token);
    if (access?.grant.clientId === client.client_id) {
      this.accessTokens.delete(request.token);
      access.grant.accessTokens.delete(request.token);
    }
    return Promise.resolve();
  }

  /** Whether token is an access token /mcp takes now. */
  accepts(token: string): boolean {
    return this.liveAccess(token) !== undefined;
  }

  /**
   * The kind of a token or revocation request, for the request log; the
   * request's form must be parsed already. undefined for any other request.
   */
  kindOf(req: Request): OAuthKind | undefined {
    if (req.method !== "POST") return undefined;
    if (req.path === "/token") {
      const grant = field(req.body, "grant_type");
      return grant === "authorization_code" || grant === "refresh_token"
        ? grant
        : "unsupported";
    }
    if (req.path === "/revoke") {
      const token = field(req.body, "token") ?? "";
      if (this.refreshTokens.has(token)) return "revoke refresh_token";
      if (this.accessTokens.has(token)) return "revoke access_token";
      return "revoke unknown";
    }
    return undefined;
  }

  private issue(grant: Grant, scopes = grant.scopes): OAuthTokens {
    const access = secret();
    grant.accessTokens.add(access);
    this.accessTokens.set(access, {
      grant,
      expiresAt: this.now() + this.ttl * 1000,
    });
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: this.ttl,
      refresh_token: grant.refreshToken,
      scope: scopes.join(" "),
    };
  }

  private liveCode(client: OAuthClientInformationFull, code: string): Code {
    const found = this.codes.get(code);
    if (found === undefined || found.expiresAt <= this.now()) {
      this.codes.delete(code);
      throw new InvalidGrantError("Unknown or expired code.");
    }
    if (found.clientId !== client.client_id) {
      throw new InvalidGrantError("The code was issued to another client.");
    }
    return found;
  }

  private liveAccess(token: string): Access | undefined {
    const access = this.accessTokens.get(token);
    if (access === undefined) return undefined;
    if (access.expiresAt > this.now()) return access;
    this.accessTokens.delete(token);
    access.grant.accessTokens.delete(token);
    return undefined;
  }

  /** RFC 8707: every request names /mcp as its resource. */
  private checkResource(resource: string | undefined): void {
    if (resource !== this.resource.href) {
      throw new InvalidTargetError(
        `resource must be ${this.resource.href}, the one this server issues tokens for.`,
      );
    }
  }
}

function isScope(value: string): boolean {
  return (SCOPES as readonly string[]).includes(value);
}

function secret(): string {
  return randomBytes(32).toString("base64url");
}

function field(body: unknown, name: string): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const value = (body as Record<string, unknown>)[name];
  return typeof value === "string" ? value : undefined;
}

/**
 * Every route of the authorization server, and `/mcp` behind its tokens,
 * for the app's root: the SDK's mcpAuthRouter, with protected resource
 * metadata (RFC 9728) for `/mcp` and authorization server metadata (RFC
 * 8414) of its own: the SDK's, saying that clients are public and that
 * redirects carry iss (RFC 9207). Rate limits are off: the hub's refresher,
 * at a short MAILER_OAUTH_TTL, would hit the SDK's defaults in a long test.
 */
export function oauthRoutes(auth: MailerAuth): Router {
  const router = express.Router();
  const options = {
    provider: auth,
    issuerUrl: auth.issuer,
    resourceServerUrl: auth.resource,
    scopesSupported: [...SCOPES],
    resourceName: "mailer",
  };
  router.use(
    "/.well-known/oauth-authorization-server",
    metadataHandler({
      ...createOAuthMetadata(options),
      // Every client is public (Clients), and iss is in every redirect.
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
    }),
  );
  router.use(
    mcpAuthRouter({
      ...options,
      authorizationOptions: { rateLimit: false },
      tokenOptions: { rateLimit: false },
      clientRegistrationOptions: { rateLimit: false },
      revocationOptions: { rateLimit: false },
    }),
  );
  router.use(
    "/mcp",
    requireBearerAuth({
      verifier: auth,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(auth.resource),
      expectedResource: auth.resource,
    }),
  );
  return router;
}
