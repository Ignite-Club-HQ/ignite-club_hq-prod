export const TEST_ASSISTANT_ORIGIN: string;
export const TEST_IDENTITY_ORIGIN: string;
export function testAssistantDiscoveryFiles(): Record<string, { contentType: string; body: string }>;
export function writeTestAssistantDiscovery(outputDirectory: string): void;