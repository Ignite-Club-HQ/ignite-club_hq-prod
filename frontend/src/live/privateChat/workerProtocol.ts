import type { PrivateChatScope } from './scope';

// An authenticated service must supply this complete roster through consensus;
// this data contract is not evidence and cannot turn on the pilot.
export type MlsMember = Readonly<{ principal: string; deviceId: string; signingKey: number[] }>;
export type MlsRoster = Readonly<{ revision: string; members: readonly MlsMember[] }>;
export type MlsHeader = Readonly<{
  conversation: string; revision: string; epoch: string;
  senderPrincipal: string; senderDeviceId: string; messageId: string;
}>;
export type MlsCiphertext = Readonly<{ header: MlsHeader; ciphertext: Uint8Array }>;
export type MlsWorkerOperation =
  | { kind: 'create'; scope: PrivateChatScope }
  | { kind: 'signingKey' }
  | { kind: 'keyPackage' }
  | { kind: 'forkConversation'; scope: PrivateChatScope }
  | { kind: 'signEnrollment'; payload: Uint8Array }
  | { kind: 'signApproval'; payload: Uint8Array }
  | { kind: 'createGroup' }
  | { kind: 'addMember'; keyPackage: Uint8Array; member: MlsMember }
  | { kind: 'addMembers'; packages: readonly { keyPackage: Uint8Array; member: MlsMember }[] }
  | { kind: 'join'; welcome: Uint8Array; roster: MlsRoster }
  | { kind: 'restore'; scope: PrivateChatScope; snapshot: Uint8Array }
  | { kind: 'encrypt'; roster: MlsRoster; header: MlsHeader; plaintext: Uint8Array }
  | { kind: 'decrypt'; roster: MlsRoster; envelope: MlsCiphertext }
  | { kind: 'snapshot' };
export type MlsWorkerReply = Readonly<{ id: number; ok: true; bytes: Uint8Array } | { id: number; ok: false }>;

export interface MlsWorkerPort {
  request(operation: MlsWorkerOperation, signal: AbortSignal): Promise<Uint8Array>;
  dispose(): void;
}

export type MlsWorkerFactory = () => MlsWorkerPort;