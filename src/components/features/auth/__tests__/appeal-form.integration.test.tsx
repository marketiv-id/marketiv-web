// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  submitAppeal: vi.fn(),
  submitAppealWithCredentials: vi.fn(),
  auth: { user: null as null | { role: string; status: string }, loading: false },
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock("@/services/auth/appeal.service", () => ({
  submitAppeal: mocks.submitAppeal,
  submitAppealWithCredentials: mocks.submitAppealWithCredentials,
}));
vi.mock("@/components/providers/AuthProvider", () => ({ useAuth: () => mocks.auth }));

let root: Root | undefined;
let host: HTMLDivElement;

async function render(element: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(element));
}

function field(label: string): HTMLInputElement | HTMLTextAreaElement | null {
  return document.querySelector(`[name="${label}"]`);
}

async function type(name: string, value: string) {
  const node = field(name);
  if (!node) throw new Error(`field ${name} tidak ada`);
  const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    document.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

const alerts = () => Array.from(document.querySelectorAll('[role="alert"]')).map((node) => node.textContent);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.auth.user = null;
  mocks.auth.loading = false;
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

describe("AppealForm (sesi akun nonaktif masih hidup)", () => {
  it("tanpa kolom email/password; alasan kosong ditolak sebelum memanggil service", async () => {
    const { AppealForm } = await import("../AppealForm");
    await render(<AppealForm needsCredentials={false} />);

    expect(field("email")).toBeNull();
    expect(field("password")).toBeNull();

    await submit();

    expect(alerts()).toContain("Alasan banding wajib diisi.");
    expect(mocks.submitAppeal).not.toHaveBeenCalled();
  });

  it("mengirim alasan + bukti lalu menampilkan konfirmasi dengan target keputusan", async () => {
    mocks.submitAppeal.mockResolvedValue({
      success: true,
      data: { appealId: "a1", status: "submitted", slaDecidedAt: "2026-12-25T00:00:00.000Z" },
    });
    const { AppealForm } = await import("../AppealForm");
    await render(<AppealForm needsCredentials={false} />);

    await type("reason", "Akun saya dipakai orang lain");
    await type("evidence", "https://bukti.test/ss.png");
    await submit();

    expect(mocks.submitAppeal).toHaveBeenCalledWith({
      reason: "Akun saya dipakai orang lain",
      evidence: "https://bukti.test/ss.png",
    });
    expect(mocks.submitAppealWithCredentials).not.toHaveBeenCalled();
    const status = document.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Banding berhasil dikirim.");
    expect(status?.textContent).toContain("2026");
    expect(document.querySelector("form")).toBeNull();
  });

  it("error server ditampilkan jelas dan form tetap terisi untuk dicoba lagi", async () => {
    mocks.submitAppeal.mockResolvedValue({
      success: false,
      data: null,
      error: "Batas waktu banding telah berakhir.",
      code: "forbidden",
    });
    const { AppealForm } = await import("../AppealForm");
    await render(<AppealForm needsCredentials={false} />);

    await type("reason", "alasan saya");
    await submit();

    expect(alerts()).toContain("Batas waktu banding telah berakhir.");
    expect(document.querySelector("form")).not.toBeNull();
    expect((field("reason") as HTMLTextAreaElement).value).toBe("alasan saya");
    const button = document.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  it("tombol nonaktif dan kirim ganda diabaikan selama proses berjalan", async () => {
    let resolve: (value: unknown) => void = () => {};
    mocks.submitAppeal.mockImplementation(() => new Promise((r) => (resolve = r)));
    const { AppealForm } = await import("../AppealForm");
    await render(<AppealForm needsCredentials={false} />);

    await type("reason", "alasan");
    await submit();
    await submit();

    expect(mocks.submitAppeal).toHaveBeenCalledOnce();
    const button = document.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.querySelector("form")?.getAttribute("aria-busy")).toBe("true");

    await act(async () => resolve({ success: false, data: null, error: "gagal" }));
    expect(button.disabled).toBe(false);
  });
});

describe("AppealForm (tanpa sesi)", () => {
  it("meminta email + password dan memakai submitAppealWithCredentials", async () => {
    mocks.submitAppealWithCredentials.mockResolvedValue({
      success: true,
      data: { appealId: "a1", status: "submitted", slaDecidedAt: "bukan-tanggal" },
    });
    const { AppealForm } = await import("../AppealForm");
    await render(<AppealForm needsCredentials />);

    await type("reason", "alasan");
    await submit();
    expect(mocks.submitAppealWithCredentials).not.toHaveBeenCalled();
    expect(alerts().length).toBeGreaterThanOrEqual(2);

    await type("email", "user@example.test");
    await type("password", "rahasia-aman");
    await submit();

    expect(mocks.submitAppealWithCredentials).toHaveBeenCalledWith(
      { email: "user@example.test", password: "rahasia-aman" },
      { reason: "alasan", evidence: "" },
    );
    expect(mocks.submitAppeal).not.toHaveBeenCalled();
    expect(document.querySelector('[role="status"]')?.textContent).toContain("Banding berhasil dikirim.");
  });

  it("kredensial salah → pesan error, bukan konfirmasi", async () => {
    mocks.submitAppealWithCredentials.mockResolvedValue({
      success: false,
      data: null,
      error: "Email atau password salah.",
      code: "validation",
    });
    const { AppealForm } = await import("../AppealForm");
    await render(<AppealForm needsCredentials />);

    await type("email", "user@example.test");
    await type("password", "salah");
    await type("reason", "alasan");
    await submit();

    expect(alerts()).toContain("Email atau password salah.");
    expect(document.querySelector('[role="status"]')).toBeNull();
  });
});

describe("AppealPageContent", () => {
  it("memuat sesi → status loading", async () => {
    mocks.auth.loading = true;
    const { AppealPageContent } = await import("../AppealPageContent");
    await render(<AppealPageContent />);
    expect(document.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Memuat sesi");
    expect(document.querySelector("form")).toBeNull();
  });

  it("tanpa sesi → form dengan email + password", async () => {
    const { AppealPageContent } = await import("../AppealPageContent");
    await render(<AppealPageContent />);
    expect(field("email")).not.toBeNull();
    expect(field("password")).not.toBeNull();
  });

  it("sesi akun ditangguhkan → form tanpa email + password", async () => {
    mocks.auth.user = { role: "creator", status: "suspended" };
    const { AppealPageContent } = await import("../AppealPageContent");
    await render(<AppealPageContent />);
    expect(field("reason")).not.toBeNull();
    expect(field("email")).toBeNull();
  });

  it("akun aktif → tidak ada form banding", async () => {
    mocks.auth.user = { role: "umkm", status: "active" };
    const { AppealPageContent } = await import("../AppealPageContent");
    await render(<AppealPageContent />);
    expect(document.querySelector("form")).toBeNull();
    expect(document.body.textContent).toContain("Akun Kamu Aktif");
    expect(document.querySelector("a")?.getAttribute("href")).toBe("/dashboard/umkm");
  });
});
