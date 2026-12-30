/**
 * Browser WebAuthn (Passkey / Sidik Jari / FaceID) helper tanpa library eksternal.
 */

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.credentials?.create) &&
    Boolean(navigator.credentials?.get)
  );
}

function base64UrlToUint8Array(base64url: string): Uint8Array {
  const padding = "=".repeat((4 - (base64url.length % 4)) % 4);
  const base64 = (base64url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function arrayBufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function createPasskeyCredential(options: any): Promise<Record<string, any>> {
  if (!isWebAuthnSupported()) {
    throw new Error("Perangkat atau browser ini belum mendukung login sidik jari / passkey.");
  }

  const publicKey: PublicKeyCredentialCreationOptions = {
    ...options,
    challenge: base64UrlToUint8Array(options.challenge).buffer as ArrayBuffer,
    user: {
      ...options.user,
      id: base64UrlToUint8Array(options.user.id).buffer as ArrayBuffer,
    },
    excludeCredentials: (options.excludeCredentials || []).map((c: any) => ({
      ...c,
      id: base64UrlToUint8Array(c.id).buffer as ArrayBuffer,
    })),
  };

  const credential = (await navigator.credentials.create({
    publicKey,
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error("Pendaftaran sidik jari dibatalkan.");
  }

  const resp = credential.response as AuthenticatorAttestationResponse;
  return {
    id: credential.id,
    rawId: arrayBufferToBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    response: {
      clientDataJSON: arrayBufferToBase64Url(resp.clientDataJSON),
      attestationObject: arrayBufferToBase64Url(resp.attestationObject),
      transports: typeof resp.getTransports === "function" ? resp.getTransports() : [],
    },
  };
}

export async function getPasskeyAssertion(options: any): Promise<Record<string, any>> {
  if (!isWebAuthnSupported()) {
    throw new Error("Perangkat atau browser ini belum mendukung login sidik jari / passkey.");
  }

  const publicKey: PublicKeyCredentialRequestOptions = {
    ...options,
    challenge: base64UrlToUint8Array(options.challenge).buffer as ArrayBuffer,
    allowCredentials: (options.allowCredentials || []).map((c: any) => ({
      ...c,
      id: base64UrlToUint8Array(c.id).buffer as ArrayBuffer,
    })),
  };

  const credential = (await navigator.credentials.get({
    publicKey,
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error("Verifikasi sidik jari dibatalkan.");
  }

  const resp = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: arrayBufferToBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    response: {
      clientDataJSON: arrayBufferToBase64Url(resp.clientDataJSON),
      authenticatorData: arrayBufferToBase64Url(resp.authenticatorData),
      signature: arrayBufferToBase64Url(resp.signature),
      userHandle: resp.userHandle ? arrayBufferToBase64Url(resp.userHandle) : null,
    },
  };
}
