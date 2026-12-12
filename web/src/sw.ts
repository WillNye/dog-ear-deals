/// <reference lib="webworker" />
/**
 * Service worker: precaches the app shell and answers the Web Share Target POST. It caches nothing at runtime:
 * proxy calls and every cross-origin request go straight to the network.
 */
import { cleanupOutdatedCaches, precacheAndRoute } from "workbox-precaching";
import { handleShareTarget, isShareTargetRequest, sweepShareInbox } from "./ui/engine/shareInbox";

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
};

self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Shared addresses nobody read (they can hold a sign-in code) don't outlive their 15 minutes.
  event.waitUntil(Promise.all([self.clients.claim(), sweepShareInbox(caches, Date.now()).catch(() => {})]));
});

// Registered before workbox's route so it answers the share POST; everything else falls through.
self.addEventListener("fetch", (event) => {
  const scope = self.registration.scope;
  if (isShareTargetRequest(event.request, scope)) {
    event.respondWith(handleShareTarget(event.request, caches, scope, Date.now()));
  }
});

cleanupOutdatedCaches();
// Answers only same-origin GETs for precached build files; no runtime caching routes are registered.
precacheAndRoute(self.__WB_MANIFEST);
