import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isFeatureRoutedToIcp } from "@/live/loadBackendRouting";
import { ChatHeaderShell } from "./ChatHeaderShell";

vi.mock("@/live/loadBackendRouting", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/live/loadBackendRouting")>(),
  isFeatureRoutedToIcp: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

function renderHeader() {
  return render(
    <MemoryRouter>
      <ChatHeaderShell
        type="team"
        name="Riverside"
        leftSlot={<button type="button">Filter threads</button>}
        rightSlot={<button type="button">Menu action</button>}
        onOpenDetails={vi.fn()}
      />
    </MemoryRouter>,
  );
}

describe("ChatHeaderShell slot composition", () => {
  it("keeps page-owned left and right slots around the shared header chrome", () => {
    renderHeader();
    const filter = screen.getByRole("button", { name: "Filter threads" });
    const back = screen.getByRole("button", { name: "Back to Messages" });
    const title = screen.getByRole("button", { name: "Open chat details for Riverside" });
    const menu = screen.getByRole("button", { name: "Menu action" });

    expect(filter.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("preserves the interactive detail affordance without owning page actions", () => {
    renderHeader();
    const details = screen.getByRole("button", { name: "Open chat details for Riverside" });
    expect(details).toHaveTextContent("Riverside");
    expect(screen.getByRole("button", { name: "Menu action" })).toBeInTheDocument();
  });
});

describe("ChatHeaderShell encryption status", () => {
  const label = "Encrypted";

  function renderEncryptionHeader(showEncryptionStatus = true) {
    return render(
      <MemoryRouter>
        <ChatHeaderShell type="team" name="U10 Rockets" sublabel="Riverside Club"
          onOpenDetails={vi.fn()} showEncryptionStatus={showEncryptionStatus} />
      </MemoryRouter>,
    );
  }

  it.each([
    ["opencloud-dev", "IGNITE_LIVE_DEV_THREAD_VETKEYS"],
    ["opencloud-prod", "IGNITE_LIVE_PROD_THREAD_VETKEYS"],
  ])("shows the encryption lock and preserves the club subtitle in %s", (environment, flag) => {
    vi.stubEnv("IGNITE_LIVE_OPENCLOUD_ENV", environment);
    vi.stubEnv(flag, "1");
    vi.mocked(isFeatureRoutedToIcp).mockReturnValue(true);
    renderEncryptionHeader();

    expect(isFeatureRoutedToIcp).toHaveBeenCalledWith("messaging");
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText(label).parentElement?.querySelector("svg.lucide-lock-keyhole")).toBeInTheDocument();
    expect(screen.getByText("Riverside Club")).toBeVisible();
    expect(screen.getByRole("button", { name: "Open chat details for U10 Rockets" }))
      .toHaveAccessibleDescription(label);
  });

  it("shows the same lock and label for a DM with its own encryption status", () => {
    render(
      <MemoryRouter>
        <ChatHeaderShell type="dm" name="Taylor" encrypted onOpenDetails={vi.fn()} />
      </MemoryRouter>,
    );
    const status = screen.getByText(label);
    expect(status).toBeVisible();
    expect(status.parentElement?.querySelector("svg.lucide-lock-keyhole")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open chat details for Taylor" }))
      .toHaveAccessibleDescription(label);
  });

  it.each([
    ["an email chat in DEV", "opencloud-dev", "1", "0", false, true],
    ["an email chat in PROD", "opencloud-prod", "0", "1", false, true],
    ["a PROD build with only the DEV flag", "opencloud-prod", "1", "0", true, true],
    ["a DEV build with only the PROD flag", "opencloud-dev", "0", "1", true, true],
    ["a header that owns its own status", "opencloud-dev", "1", "0", true, false],
  ])("omits the shared label for %s", (_name, environment, devFlag, prodFlag, icp, showEncryptionStatus) => {
    vi.stubEnv("IGNITE_LIVE_OPENCLOUD_ENV", environment);
    vi.stubEnv("IGNITE_LIVE_DEV_THREAD_VETKEYS", devFlag);
    vi.stubEnv("IGNITE_LIVE_PROD_THREAD_VETKEYS", prodFlag);
    vi.mocked(isFeatureRoutedToIcp).mockReturnValue(icp);
    renderEncryptionHeader(showEncryptionStatus);

    expect(screen.queryByText(label)).not.toBeInTheDocument();
  });
});

function SearchableHeader({ onSearch = vi.fn() }: { onSearch?: (query: string) => void }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <ChatHeaderShell
      type="team"
      name="Riverside"
      search={{ onSearch, isOpen, onOpenChange: setIsOpen }}
      rightSlot={<button type="button">Menu action</button>}
    />
  );
}

function renderSearchableHeader() {
  return render(
    <MemoryRouter>
      <SearchableHeader />
    </MemoryRouter>,
  );
}

describe("ChatHeaderShell search composition", () => {
  it("places the shared search trigger before page-owned actions", () => {
    renderSearchableHeader();
    const search = screen.getByRole("button", { name: "Search messages" });
    const menu = screen.getByRole("button", { name: "Menu action" });
    expect(search.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens and closes the shared search overlay without replacing the header API", () => {
    renderSearchableHeader();
    fireEvent.click(screen.getByRole("button", { name: "Search messages" }));
    const input = screen.getByPlaceholderText("Search messages...");
    expect(input).toBeInTheDocument();
    const overlay = input.closest("div.absolute");
    fireEvent.click(overlay!.querySelector("button")!);
    expect(screen.queryByPlaceholderText("Search messages...")).not.toBeInTheDocument();
  });
});
