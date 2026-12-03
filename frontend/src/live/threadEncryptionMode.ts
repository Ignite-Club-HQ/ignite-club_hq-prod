import { resolveAuthBackend } from "./authBackendMode";
import { opencloudEnvironment } from "./opencloudEnvironment";

export function threadEncryptionBuild(): boolean {
  const environment = opencloudEnvironment();
  return (environment === "opencloud-dev" && import.meta.env.IGNITE_LIVE_DEV_THREAD_VETKEYS === "1") ||
    (environment === "opencloud-prod" && import.meta.env.IGNITE_LIVE_PROD_THREAD_VETKEYS === "1");
}

export function privateThreadStorage(): boolean {
  return threadEncryptionBuild() && resolveAuthBackend() === "icp";
}

export const encryptedThreadBodyTag = "ignite-thread-v1:";
export const isEncryptedThreadBody = (body: unknown) => typeof body === "string" && body.startsWith(encryptedThreadBodyTag);
