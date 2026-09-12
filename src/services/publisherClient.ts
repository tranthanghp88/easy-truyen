import { validatePublishBookCommand, type PublishBookCommand, type PublishBookResult } from "../publishing/contracts";

declare global {
  interface Window {
    __PUBLISHER_API_URL__?: string;
  }
}

export class PublisherClientError extends Error {
  public code: string;
  public status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "PublisherClientError";
    this.status = status;
    this.code = code;
  }
}

export async function publishBook(
  command: PublishBookCommand,
  coverFile: File | null,
  accessToken: string
): Promise<PublishBookResult> {
  const validation = validatePublishBookCommand(command);
  if (!validation.isValid) throw new PublisherClientError(400, validation.errorCode || "INVALID_REQUEST", validation.reason || "Yêu cầu không hợp lệ");
  const formData = new FormData();
  formData.append("command", JSON.stringify(command));
  if (coverFile) {
    formData.append("cover", coverFile);
  }

  const baseUrl = (
    typeof window !== "undefined" && window.__PUBLISHER_API_URL__
  ) || import.meta.env.VITE_PUBLISHER_API_URL || "/api/publisher/publish";
  let response: Response;
  try {
    response = await fetch(baseUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`
    },
    body: formData
  });
  } catch {
    throw new PublisherClientError(0, "NETWORK_ERROR", "Không thể kết nối tới dịch vụ đăng truyện");
  }

  let rawJson: {
    result?: PublishBookResult;
    error?: {
      code: string;
      message: string;
    };
  };
  try {
    rawJson = await response.json();
  } catch {
    throw new PublisherClientError(response.status, "SERVER_ERROR", `Server returned status ${response.status}`);
  }

  if (!response.ok) {
    const errCode = rawJson.error?.code || "HTTP_ERROR";
    const errMessage = rawJson.error?.message || `Server returned status ${response.status}`;
    throw new PublisherClientError(response.status, errCode, errMessage);
  }

  const result = rawJson.result;
  if (
    !result ||
    typeof result.publishId !== "string" ||
    typeof result.bookId !== "string" ||
    typeof result.slug !== "string" ||
    !Number.isInteger(result.revision) ||
    !["applied", "duplicate", "unchanged", "conflict"].includes(result.status)
  ) {
    throw new PublisherClientError(response.status, "SERVER_ERROR", "Phản hồi đăng truyện không hợp lệ");
  }
  if (result.status === "conflict") throw new PublisherClientError(409, "CONFLICT", "Phiên bản truyện đã thay đổi");
  return result;
}
