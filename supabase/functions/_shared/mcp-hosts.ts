const CONFIGURED_HOST = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

export function mcpAllowedHosts(
  supabaseUrl: string,
  resourceUrl: string,
  configuredHosts = "",
): string[] {
  const configured = configuredHosts
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => CONFIGURED_HOST.test(host));

  return [...new Set([
    new URL(supabaseUrl).hostname.toLowerCase(),
    new URL(resourceUrl).hostname.toLowerCase(),
    ...configured,
  ])];
}

export function mcpForwardedHosts(headers: Headers): string[] {
  const forwarded = headers.get("x-forwarded-host");
  if (!forwarded) return [];

  return forwarded
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host.length > 0);
}

type HostHeaderValidator = (
  request: Request,
  allowedHostnames: string[],
) => Response | undefined;

export function mcpProxyHostValidationResponse(
  request: Request,
  allowedHostnames: string[],
  validate: HostHeaderValidator,
): Response | undefined {
  const directHostError = validate(request, allowedHostnames);
  if (directHostError) return directHostError;

  for (const forwardedHost of mcpForwardedHosts(request.headers)) {
    const forwardedHostError = validate(
      new Request(request.url, { headers: { host: forwardedHost } }),
      allowedHostnames,
    );
    if (forwardedHostError) return forwardedHostError;
  }
  return undefined;
}
