import React from "react";
import { act, render } from "@testing-library/react-native";
import { AuthReopenSurfaces } from "@/components/auth/AuthReopenSurfaces";

let mockUserId: string | null = "user-1";
let mockPending: Record<string, unknown> | null = null;
const mockConsume = jest.fn();
const mockEditor = jest.fn((_props: Record<string, unknown>) => null);
const mockComments = jest.fn((_props: Record<string, unknown>) => null);

jest.mock("@/lib/auth/store", () => ({
  useAuthStore: (select: (state: { user: { id: string } | null }) => unknown) =>
    select({ user: mockUserId ? { id: mockUserId } : null }),
}));
jest.mock("@/lib/auth/return-origin", () => ({
  consumeAuthReopen: (kind: string) => mockConsume(kind),
  peekAuthReopen: () => mockPending,
  subscribeAuthReopen: () => () => {},
}));
jest.mock("@/components/reflections/WriteReflectionSheet", () => ({
  WriteReflectionSheet: (props: Record<string, unknown>) => mockEditor(props),
}));
jest.mock("@/components/reflections/CommentsSheet", () => ({
  CommentsSheet: (props: Record<string, unknown>) => mockComments(props),
}));

beforeEach(() => {
  mockPending = null;
  mockUserId = "user-1";
  mockConsume.mockReset().mockReturnValue(null);
  mockEditor.mockClear();
  mockComments.mockClear();
});

describe("reopening a surface after sign-in (W13)", () => {
  it("reopens reflection editor once with safe range and no guest text, and does nothing for guests", () => {
    mockConsume.mockImplementation((kind: string) =>
      kind === "reflection-editor" ? { kind, surah: 2, ayahStart: 255, ayahEnd: 257 } : null,
    );
    const v1 = render(<AuthReopenSurfaces surface="mushaf" />);
    const props = mockEditor.mock.calls.at(-1)?.[0] ?? {};
    expect(props).toMatchObject({ open: true, surah: 2, ayahStart: 255, ayahEnd: 257 });
    expect(props).not.toHaveProperty("initialContent");
    v1.unmount();

    mockConsume.mockReset().mockReturnValue({ kind: "comments", reflectionId: "r" });
    mockUserId = null;
    render(<AuthReopenSurfaces surface="feed" />);
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockComments).not.toHaveBeenCalled();
  });

  it("reopens comments only for the matching surface and closes on account change", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    mockPending = { kind: "comments", reflectionId: id, surface: "mushaf" };
    mockConsume.mockImplementation((kind: string) => (kind === "comments" ? mockPending : null));
    const v1 = render(<AuthReopenSurfaces surface="feed" />);
    expect(mockConsume).not.toHaveBeenCalledWith("comments");
    expect(mockComments).not.toHaveBeenCalled();
    v1.unmount();

    const request = { kind: "comments", reflectionId: id, surface: "feed" };
    mockPending = request;
    mockConsume.mockImplementation((kind: string) => (kind === "comments" ? request : null));
    const v2 = render(<AuthReopenSurfaces surface="feed" />);
    expect(mockComments.mock.calls.at(-1)?.[0]).toMatchObject({ reflectionId: id });
    mockComments.mockClear();
    mockConsume.mockReturnValue(null);
    mockUserId = "user-2";
    act(() => v2.rerender(<AuthReopenSurfaces surface="feed" />));
    expect(mockComments).not.toHaveBeenCalled();
  });
});
