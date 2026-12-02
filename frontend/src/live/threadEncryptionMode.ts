import { resolveAuthBackend } from "./authBackendMode";
import { opencloudEnvironment } from "./opencloudEnvironment";

export function threadEncryptionBuild(): boolean {
  return import.meta.env.IGNITE_LIVE_DEV_THREAD_VETKEYS === "1" && opencloudEnvironment() === "opencloud-dev";
}

export function privateThreadStorage(): boolean {
  return threadEncryptionBuild() && resolveAuthBackend() === "icp";
}

export const encryptedThreadBodyTag = "ignite-thread-v1:";
export const isEncryptedThreadBody = (body: unknown) => typeof body === "string" && body.startsWith(encryptedThreadBodyTag);
