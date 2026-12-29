import { buildProviders, targets } from "@movie-web/providers";
import type { MetaOutput } from "@movie-web/providers";

import { isExtensionActiveCached } from "@/backend/extension/messaging";
import { makeExtensionFetcher, makeFallbackFetcher, makeLoadBalancedSimpleProxyFetcher } from "@/backend/providers/fetchers";
import { getLocalEmbeds, getLocalSources } from "@/backend/providers/providerOverrides";

export function getProviders() {
  const extensionActive = isExtensionActiveCached();
  const builder = buildProviders()
    .setTarget(extensionActive ? targets.BROWSER_EXTENSION : targets.BROWSER)
    .setFetcher(extensionActive ? makeExtensionFetcher() : makeFallbackFetcher())
    .setProxiedFetcher(makeLoadBalancedSimpleProxyFetcher());

  if (extensionActive) builder.enableConsistentIpForRequests();

  // Keep bundled providers available, applying local fixes for known scraper issues.
  for (const source of getLocalSources()) builder.addSource(source);
  for (const embed of getLocalEmbeds()) builder.addEmbed(embed);

  return builder.build();
}

export function getAvailableProviderMetadata(): MetaOutput[] {
  const providers = getProviders();
  return [...providers.listSources(), ...providers.listEmbeds()];
}
