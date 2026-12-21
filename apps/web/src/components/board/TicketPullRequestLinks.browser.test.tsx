import {
  BoardId,
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type RepositoryIdentity,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  openLink: vi.fn(),
  identity: null as RepositoryIdentity | null,
}));

vi.mock("~/state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => vi.fn(),
}));
vi.mock("~/browser/useOpenLink", () => ({ useOpenLink: () => state.openLink }));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("local"),
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProject: (() =>
    state.identity === null ? null : { repositoryIdentity: state.identity }) as never,
}));

import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { render } from "../../../test/render";
import { TicketPullRequestLinks } from "./TicketPullRequestLinks";

const environmentId = EnvironmentId.make("local");
const board = { projectId: ProjectId.make("project"), id: BoardId.make("board") } as never;

const gitlabProject: RepositoryIdentity = {
  canonicalKey: "git.acme.dev/acme/app",
  provider: SourceControlProviderKind.make("gitlab"),
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@git.acme.dev:acme/app" },
};

function setup(identity: RepositoryIdentity | null = null) {
  state.openLink.mockReset().mockResolvedValue(undefined);
  state.identity = identity;
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    pullRequestLinksOpenInApp: false,
    browserLinkTarget: "system",
  });
}

const links = (
  pullRequests: ReadonlyArray<{ host: string; repository: string; number: number }>,
) => (
  <TicketPullRequestLinks
    environmentId={environmentId}
    state={{ board }}
    ticket={{ links: { threads: [], pullRequests } as never }}
  />
);

it("opens a GitHub pull request chip at its URL", async () => {
  setup();
  await using screen = await render(
    links([{ host: "github.com", repository: "acme/app", number: 7 }]),
  );

  const chip = screen.getByRole("link", { name: "acme/app#7" });
  await expect.element(chip).toHaveAttribute("href", "https://github.com/acme/app/pull/7");
  await userEvent.click(chip);
  expect(state.openLink).toHaveBeenCalledTimes(1);
  expect(state.openLink.mock.calls[0]?.[0]).toBe("https://github.com/acme/app/pull/7");
});

it("builds a non-GitHub host's URL in that host's own shape", async () => {
  setup();
  await using screen = await render(
    links([{ host: "gitlab.com", repository: "acme/group/app", number: 12 }]),
  );

  const chip = screen.getByRole("link", { name: "acme/group/app#12" });
  await expect
    .element(chip)
    .toHaveAttribute("href", "https://gitlab.com/acme/group/app/-/merge_requests/12");
  await userEvent.click(chip);
  expect(state.openLink.mock.calls[0]?.[0]).toBe(
    "https://gitlab.com/acme/group/app/-/merge_requests/12",
  );
});

it("resolves a self-hosted key through the project that owns that host", async () => {
  setup(gitlabProject);
  await using screen = await render(
    links([{ host: "git.acme.dev", repository: "acme/app", number: 3 }]),
  );

  await expect
    .element(screen.getByRole("link", { name: "acme/app#3" }))
    .toHaveAttribute("href", "https://git.acme.dev/acme/app/-/merge_requests/3");
});

it("leaves a chip as plain text when no host can place it", async () => {
  setup();
  await using screen = await render(
    links([{ host: "git.unknown.example", repository: "acme/app", number: 3 }]),
  );

  await expect.element(screen.getByText("acme/app#3")).toBeVisible();
  await expect.element(screen.getByRole("link")).not.toBeInTheDocument();
});
