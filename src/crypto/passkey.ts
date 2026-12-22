export interface PasskeyEnvelope {
  ciphertext: string;
  nonce: string;
}

export interface PasskeyBinding {
  userId: string;
  credentialId: string;
  rpId: string;
  endpointId?: string;
}

export interface AccountPasskey {
  id: string;
  name: string;
  rpId: string;
  createdAt: string;
  lastUsedAt: string | null;
  envelope?: PasskeyEnvelope;
}

export interface PasskeyDirectory {
  rpId?: string;
  passkeys: AccountPasskey[];
}

export function supportsPasskeys() {
  return typeof PublicKeyCredential !== "undefined" && Boolean(
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function"
    && typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function"
  );
}

export async function hasPlatformAuthenticator(): Promise<boolean> {
  if (!supportsPasskeys() || typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== "function") {
    return false;
  }
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

function prfRequest(): AuthenticationExtensionsClientInputs {
  return { prf: { eval: { first: new TextEncoder().encode("Mint Notes vault passkey v1") } } };
}

function readPrf(credential: PublicKeyCredential): ArrayBuffer {
  const result = credential.getClientExtensionResults().prf?.results?.first;
  if (!result || result.byteLength !== 32) throw new Error("PASSKEY_PRF_UNAVAILABLE");
  if (result instanceof ArrayBuffer) return result;
  const bytes = new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  const owned = bytes.slice().buffer;
  bytes.fill(0);
  return owned;
}

function base64url(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function credentialIdBytes(id: string): ArrayBuffer {
  return Uint8Array.from(atob(id.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0)).buffer;
}

export async function createPasskey(options: PublicKeyCredentialCreationOptionsJSON) {
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
  const credential = await navigator.credentials.create({ publicKey: { ...publicKey, extensions: prfRequest() } });
  if (!(credential instanceof PublicKeyCredential) || !(credential.response instanceof AuthenticatorAttestationResponse)) {
    throw new Error("PASSKEY_VERIFICATION_FAILED");
  }
  const prfExtension = credential.getClientExtensionResults().prf;
  const hasInlinePrf = Boolean(prfExtension?.results?.first && prfExtension.results.first.byteLength === 32);
  if (!prfExtension?.enabled && !hasInlinePrf) throw new Error("PASSKEY_PRF_UNAVAILABLE");
  const rpId = publicKey.rp.id;
  if (!rpId) throw new Error("PASSKEY_VERIFICATION_FAILED");
  // Use inline PRF output from create() when available; fall back to assertion evaluation otherwise.
  const prf = hasInlinePrf ? readPrf(credential) : (await requestLocalPasskey(credential.id, rpId)).prf;
  return {
    prf,
    rpId,
    credential: {
      id: credential.id,
      rawId: base64url(credential.rawId),
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: base64url(credential.response.clientDataJSON),
        attestationObject: base64url(credential.response.attestationObject)
      }
    }
  };
}

async function requestPasskey(options: PublicKeyCredentialRequestOptions, signal?: AbortSignal) {
  const credential = await navigator.credentials.get({ publicKey: { ...options, extensions: prfRequest() }, signal });
  if (!(credential instanceof PublicKeyCredential) || !(credential.response instanceof AuthenticatorAssertionResponse)) {
    throw new Error("PASSKEY_VERIFICATION_FAILED");
  }
  return { credential, response: credential.response, prf: readPrf(credential) };
}

export async function authenticatePasskey(options: PublicKeyCredentialRequestOptionsJSON) {
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options);
  const { credential, response, prf } = await requestPasskey(publicKey);
  if ((!response.userHandle && !publicKey.allowCredentials?.length) || !publicKey.rpId) {
    new Uint8Array(prf).fill(0);
    throw new Error("PASSKEY_VERIFICATION_FAILED");
  }
  return {
    prf,
    rpId: publicKey.rpId,
    credential: {
      id: credential.id,
      rawId: base64url(credential.rawId),
      type: "public-key",
      clientExtensionResults: {},
      response: {
        clientDataJSON: base64url(response.clientDataJSON),
        authenticatorData: base64url(response.authenticatorData),
        signature: base64url(response.signature),
        ...(response.userHandle ? { userHandle: base64url(response.userHandle) } : {})
      }
    }
  };
}

export async function requestLocalPasskey(credentialId: string, rpId: string) {
  const result = await requestPasskey({
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rpId,
    allowCredentials: [{ id: credentialIdBytes(credentialId), type: "public-key" }],
    userVerification: "required",
    timeout: 90_000
  });
  if (result.credential.id !== credentialId) {
    new Uint8Array(result.prf).fill(0);
    throw new Error("PASSKEY_VERIFICATION_FAILED");
  }
  return result;
}

export async function requestAnyLocalPasskey(credentials: Array<{ credentialId: string; rpId: string }>, signal?: AbortSignal) {
  const first = credentials[0];
  if (!first) throw new Error("PASSKEY_VERIFICATION_FAILED");
  const rpId = first.rpId;
  const matching = credentials.filter((entry) => entry.rpId === rpId);
  const result = await requestPasskey({
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rpId,
    allowCredentials: matching.map((entry) => ({ id: credentialIdBytes(entry.credentialId), type: "public-key" as const })),
    userVerification: "required",
    timeout: 90_000
  }, signal);
  const selected = matching.find((entry) => entry.credentialId === result.credential.id);
  if (!selected) {
    new Uint8Array(result.prf).fill(0);
    throw new Error("PASSKEY_VERIFICATION_FAILED");
  }
  return { credentialId: selected.credentialId, rpId: selected.rpId, prf: result.prf };
}
