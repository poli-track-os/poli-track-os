import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useParams } from "react-router";
import App from "@/App";

vi.mock("@/components/NewsroomAccessGate", () => ({
  default: function MockNewsroomAccessGate({ children }: { children: ReactNode }) {
    return <>{children}</>;
  },
}));

vi.mock("@/pages/Newsroom.tsx", () => ({
  default: function MockNewsroom() {
    const params = useParams();
    return <div>case={params.id}; section={params.section}</div>;
  },
}));

vi.mock("@/pages/NewsroomCanvas.tsx", () => ({
  default: function MockNewsroomCanvas() {
    const params = useParams();
    return <div>canvas-case={params.id}</div>;
  },
}));

describe("private newsroom routing", () => {
  beforeEach(() => window.history.replaceState({}, "", "/"));

  it("binds the investigation and section parameters", async () => {
    window.history.replaceState({}, "", "/newsroom/investigations/11111111-1111-4111-8111-111111111111/evidence");
    render(<App />);
    expect(await screen.findByText("case=11111111-1111-4111-8111-111111111111; section=evidence")).toBeInTheDocument();
  });

  it("keeps the visual editor on its separately lazy-loaded route", async () => {
    window.history.replaceState({}, "", "/newsroom/investigations/22222222-2222-4222-8222-222222222222/canvas");
    render(<App />);
    expect(await screen.findByText("canvas-case=22222222-2222-4222-8222-222222222222")).toBeInTheDocument();
  });
});
