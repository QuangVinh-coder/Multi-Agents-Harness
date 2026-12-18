// @vitest-environment node
import { describe, expect, it } from "vitest";
import { repositoryOwnerAvatar } from "./repository-avatar";

describe("repositoryOwnerAvatar", () => {
	it("uses the remote owner before GitHub has answered", () => {
		expect(repositoryOwnerAvatar("https://github.com/acme/widgets.git")).toEqual({
			owner: "acme",
			url: "https://avatars.githubusercontent.com/acme?s=64",
		});
	});

	it("uses GitHub's canonical owner and id-based avatar for a renamed repository", () => {
		const canonical = { repo: "ExampleNew/demo-app", ownerAvatarUrl: "https://avatars.githubusercontent.com/u/310302959?v=4" };
		expect(repositoryOwnerAvatar("https://github.com/ExampleOld/demo-app.git", canonical)).toEqual({
			owner: "ExampleNew",
			url: "https://avatars.githubusercontent.com/u/310302959?v=4&s=64",
		});
		expect(repositoryOwnerAvatar("git@github.com:ExampleOld/demo-app.git", canonical)?.owner).toBe("ExampleNew");
	});

	it("falls back to the canonical login when no id-based avatar is known", () => {
		expect(repositoryOwnerAvatar("https://github.com/ExampleOld/demo-app", { repo: "ExampleNew/demo-app" })?.url)
			.toBe("https://avatars.githubusercontent.com/ExampleNew?s=64");
	});

	it("never loads an avatar from another host", () => {
		expect(repositoryOwnerAvatar("https://github.com/acme/widgets", { repo: "acme/widgets", ownerAvatarUrl: "https://evil.example/a.png" })?.url)
			.toBe("https://avatars.githubusercontent.com/acme?s=64");
	});

	it("ignores a malformed canonical repository", () => {
		expect(repositoryOwnerAvatar("https://github.com/acme/widgets", { repo: "not a repo" })?.owner).toBe("acme");
	});

	it("applies canonical data only to github.com remotes", () => {
		const canonical = { repo: "other/widgets", ownerAvatarUrl: "https://avatars.githubusercontent.com/u/1?v=4" };
		expect(repositoryOwnerAvatar("https://bitbucket.org/acme/widgets", canonical)?.owner).toBe("acme");
		expect(repositoryOwnerAvatar("https://git.internal.example/acme/widgets", canonical)).toBeNull();
	});
});
