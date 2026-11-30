import { ethers } from "ethers";

export function passwordIssue(password: string, confirm: string): string {
  const size = new TextEncoder().encode(password).length;
  if (size < 6 || size > 32) return "The password must be 6 to 32 bytes.";
  if (password !== confirm) return "Type the same password in both boxes.";
  return "";
}

export function addressFromPublicKey(publicKey: string): string {
  const hex = publicKey.startsWith("0x") ? publicKey : `0x${publicKey}`;
  return ethers.getAddress(ethers.computeAddress(hex));
}

export function haloProblem(error: unknown, secret: string): string {
  let text = "Something went wrong.";
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: string }).message;
    if (message) text = message;
  } else if (error instanceof Error) {
    text = error.message;
  } else if (typeof error === "string") {
    text = error;
  }
  if (secret) text = text.split(secret).join("the password");
  if (text.includes("KEY_ALREADY_EXISTS")) {
    return "Slot 3 already has a key. Read the chip again.";
  }
  if (text.includes("INVALID_KEY_NO") || text.includes("INVALID_KEY")) {
    return "This chip refused slot 3. The password key needs HaLo firmware 01.C7 or later.";
  }
  if (text.includes("WRONG_PWD")) return "The chip rejected that password.";
  if (text.includes("PWD_ALREADY_SET")) return "A password is already saved on slot 3.";
  if (text.includes("INVALID_LENGTH")) return "The password must be 6 to 32 bytes.";
  if (text.includes("KEY_NOT_INITIALIZED")) return "Slot 3 has no key yet.";
  if (text.includes("CRYPTO_ERROR")) {
    return "The chip could not continue that step. Hold it steady and try again.";
  }
  if (text.includes("NotReadableError") || text.includes("credential manager")) {
    return "The phone lost the tap. The password key is still on the chip. Hold Nearfield Circuit Genesis to the back of the phone until the prompt finishes, then try this step again.";
  }
  return text;
}
