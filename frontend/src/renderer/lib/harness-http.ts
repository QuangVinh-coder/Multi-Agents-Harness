import { getApiBaseUrl } from "./api-client";

export function resolveApiBaseUrl(): string {
	const base = getApiBaseUrl().trim();
	if (base) return base.replace(/\/+$/, "");
	if (typeof window !== "undefined") return window.location.origin;
	return "http://127.0.0.1:3001";
}

export async function parseErrorMessage(response: Response): Promise<string> {
	try {
		const body = (await response.json()) as {
			message?: unknown;
			error?: unknown;
		};
		if (typeof body.message === "string" && body.message) return body.message;
		if (typeof body.error === "string" && body.error) return body.error;
		if (body.error && typeof body.error === "object" && "message" in body.error) {
			const nested = (body.error as { message?: unknown }).message;
			if (typeof nested === "string" && nested) return nested;
		}
	} catch {
		// Fall through to status text.
	}
	return `HTTP ${response.status} ${response.statusText}`.trim();
}

export class HarnessHttpError extends Error {
	readonly status: number;

	constructor(message: string, status: number) {
		super(message);
		this.name = "HarnessHttpError";
		this.status = status;
	}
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
		throw new HarnessHttpError(await parseErrorMessage(response), response.status);
	}
	return (await response.json()) as T;
}
