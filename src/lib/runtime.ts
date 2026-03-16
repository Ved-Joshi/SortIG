import type { RuntimeRequest, RuntimeResponse } from "@/lib/messages";

export async function runtimeRequest(request: RuntimeRequest): Promise<RuntimeResponse> {
  const response = (await chrome.runtime.sendMessage(request)) as RuntimeResponse;
  return response;
}
