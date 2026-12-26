import { getApiBaseUrl } from "./api-client";

export function resolveApiBaseUrl(): string {
	const base = getApiBaseUrl().trim();
	if (base) return base.replace(/\/+$/, "");
	if (typeof window !== "undefined") return window.location.origin;
	return "http://127.0.0.1:3001";
}

interface ErrorBody {
	message?: unknown;
	error?: unknown;
	code?: unknown;
	details?: unknown;
}

async function readErrorBody(response: Response): Promise<ErrorBody> {
	try {
		return ((await response.json()) as ErrorBody | null) ?? {};
	} catch {
		return {}; // the status line has to say it all then
	}
}

function errorMessageIn(body: ErrorBody, response: Response): string {
	if (typeof body.message === "string" && body.message) return body.message;
	if (typeof body.error === "string" && body.error) return body.error;
	if (body.error && typeof body.error === "object" && "message" in body.error) {
		const nested = (body.error as { message?: unknown }).message;
		if (typeof nested === "string" && nested) return nested;
	}
	return `HTTP ${response.status} ${response.statusText}`.trim();
}

export async function parseErrorMessage(response: Response): Promise<string> {
	return errorMessageIn(await readErrorBody(response), response);
}

/** The daemon said no. `code` names the reason for programs, and `details` says what it is about, for example a branch. */
export class HarnessHttpError extends Error {
	readonly status: number;
	readonly code: string;
	readonly details: Record<string, unknown>;

	constructor(message: string, status: number, code = "", details: Record<string, unknown> = {}) {
		super(message);
		this.name = "HarnessHttpError";
		this.status = status;
		this.code = code;
		this.details = details;
	}
}

async function httpErrorOf(response: Response): Promise<HarnessHttpError> {
	const body = await readErrorBody(response);
	const code = typeof body.code === "string" ? body.code : "";
	const details = body.details && typeof body.details === "object" ? (body.details as Record<string, unknown>) : {};
	return new HarnessHttpError(errorMessageIn(body, response), response.status, code, details);
}

export async function harnessFetch<T>(path: string, init?: RequestInit): Promise<T> {
	const url = `${resolveApiBaseUrl()}${path}`;
	const response = await fetch(url, {
		...init,
		headers: {
			"Content-Type": "application/json",
			...(init?.headers ?? {}),
		},
	});
	if (!response.ok) {
		throw await httpErrorOf(response);
	}
	return (await response.json()) as T;
}
