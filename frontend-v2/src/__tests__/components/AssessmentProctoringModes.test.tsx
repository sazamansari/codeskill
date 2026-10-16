import React from "react";
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Page from "@/app/assessments/[id]/take/page";
import { studentAssessmentsAPI } from "@/config/api";
import { clearAssessmentFaceReference, setAssessmentFaceReference, checkAssessmentFace } from "@/lib/assessment-face-verification";

const mockStopCamera = jest.fn();
const mockRouter = { replace: jest.fn() };
const mockVideo = document.createElement("video");
Object.defineProperties(mockVideo, { readyState: { value: 2 }, videoWidth: { value: 640 }, videoHeight: { value: 480 } });
const mockVideoRef = { current: mockVideo };
let mockFaceTick: (() => void) | null = null;

jest.mock("react", () => ({ ...jest.requireActual("react"), use: () => ({ id: "exam-modes" }) }));
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
jest.mock("@/config/api", () => ({
  studentAssessmentsAPI: {
    getOverview: jest.fn(),
    startAttempt: jest.fn(),
    submitAttempt: jest.fn(),
    saveProgress: jest.fn().mockResolvedValue({}),
    recordViolation: jest.fn().mockResolvedValue({ data: { provisionalPenalty: 2, totalViolations: 1 } }),
  },
}));
jest.mock("@/lib/assessment-face-verification", () => ({
  ...jest.requireActual("@/lib/assessment-face-verification"),
  checkAssessmentFace: jest.fn(),
}));
let mockFaceCount = 1;
jest.mock("@/hooks/useAssessmentMedia", () => ({
  useAssessmentMedia: () => ({
    videoRef: mockVideoRef,
    attachVideo: jest.fn(),
    cameraActive: true,
    micActive: true,
    audioLevel: 0,
    cameraError: null,
    faceCount: mockFaceCount,
    faceDetectionStatus: "active",
    stopCamera: mockStopCamera,
  }),
}));
jest.mock("@/components/assessment/DSAAssessmentEditor", () => () => null);
jest.mock("@/components/assessment/SafeExamBrowser", () => ({ children, onFullscreenEntered }: {
  children: React.ReactNode; onFullscreenEntered: () => void;
}) => <div><button onClick={onFullscreenEntered}>Enter Fullscreen</button>{children}</div>);

beforeEach(() => {
  jest.clearAllMocks();
  mockFaceCount = 1;
  mockFaceTick = null;
  jest.spyOn(window, "setInterval").mockImplementation(((callback: TimerHandler, delay?: number) => {
    if (delay === 2500 && typeof callback === "function") mockFaceTick = callback as () => void;
    return 1 as unknown as ReturnType<typeof setInterval>;
  }) as typeof window.setInterval);
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: jest.fn() } as any);
  jest.mocked(checkAssessmentFace).mockResolvedValue({ status: "match" } as any);
  setAssessmentFaceReference("exam-modes", { embedding: [0.1, 0.2], capturedAt: Date.now() });
});

afterEach(() => {
  clearAssessmentFaceReference("exam-modes");
  jest.restoreAllMocks();
});

describe("Assessment Proctoring Modes Frontend Tests", () => {
  it("proctored_manual mode does NOT auto-submit on 5 face warnings and requires explicit student confirmation", async () => {
    mockFaceCount = 2;
    jest.mocked(studentAssessmentsAPI.getOverview).mockResolvedValue({
      data: {
        assessment: {
          mode: "proctored_manual",
          submissionPolicy: "manual",
          proctoring: { enabled: true, penaltiesEnabled: true, deductionPerViolation: 2 },
        },
      },
    } as any);

    jest.mocked(studentAssessmentsAPI.startAttempt).mockResolvedValue({
      data: {
        mode: "proctored_manual",
        submissionPolicy: "manual",
        provisionalPenalty: 0,
        startedAt: new Date().toISOString(),
        durationMinutes: 60,
        questions: [{ _id: "q1", question: "Explain event loop", questionType: "MCQ", options: ["A", "B"] }],
      },
    } as any);

    jest.mocked(studentAssessmentsAPI.submitAttempt).mockResolvedValue({ data: {} } as any);

    render(<Page params={Promise.resolve({ id: "exam-modes" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Enter Fullscreen" }));
    expect(await screen.findByText("Explain event loop")).toBeInTheDocument();

    // Verify mode indicator badge
    expect(screen.getByText("Manual Submission")).toBeInTheDocument();

    const sample = async (status: string) => {
      jest.mocked(checkAssessmentFace).mockResolvedValue({ status } as any);
      await act(async () => {
        mockFaceTick?.();
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    // Trigger 5 warnings
    for (let warning = 0; warning < 5; warning++) {
      await sample("multiple-faces");
      await sample("multiple-faces");
      await sample("matched");
    }

    // Because mode is proctored_manual, auto-submission must NOT have been called!
    expect(studentAssessmentsAPI.submitAttempt).not.toHaveBeenCalled();

    // Open submit modal explicitly
    const submitBtn = screen.getByRole("button", { name: "Submit Test" });
    fireEvent.click(submitBtn);

    // Modal should be visible with manual mode notice
    expect(screen.getByText("Finalize & Submit Assessment")).toBeInTheDocument();
    expect(screen.getByText(/In Manual Submission mode, your attempt is only finalized upon this explicit confirmation/i)).toBeInTheDocument();

    // Click confirm & finalize submission
    const confirmBtn = screen.getByRole("button", { name: /Confirm & Finalize Submission/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(studentAssessmentsAPI.submitAttempt).toHaveBeenCalledTimes(1);
    });
  });

  it("non_proctored mode displays non-proctored indicator and confirms with 0 penalties", async () => {
    jest.mocked(studentAssessmentsAPI.getOverview).mockResolvedValue({
      data: {
        assessment: {
          mode: "non_proctored",
          submissionPolicy: "manual",
          proctoring: { enabled: false },
        },
      },
    } as any);

    jest.mocked(studentAssessmentsAPI.startAttempt).mockResolvedValue({
      data: {
        mode: "non_proctored",
        submissionPolicy: "manual",
        provisionalPenalty: 0,
        startedAt: new Date().toISOString(),
        durationMinutes: 60,
        questions: [{ _id: "q1", question: "Non proctored q", questionType: "MCQ", options: ["A", "B"] }],
      },
    } as any);

    render(<Page params={Promise.resolve({ id: "exam-modes" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Enter Fullscreen" }));
    expect(await screen.findByText("Non proctored q")).toBeInTheDocument();

    // Verify Non-Proctored indicator
    expect(screen.getByText("Non-Proctored")).toBeInTheDocument();

    // Open modal
    const submitBtn = screen.getByRole("button", { name: "Submit Test" });
    fireEvent.click(submitBtn);

    expect(screen.getByText(/Non-Proctored Assessment: No proctoring penalties apply/i)).toBeInTheDocument();
  });

  it("does NOT auto-submit when page is reloaded or beforeunload is triggered", async () => {
    jest.mocked(studentAssessmentsAPI.getOverview).mockResolvedValue({
      data: {
        assessment: {
          mode: "proctored_standard",
          submissionPolicy: "auto",
          proctoring: { enabled: true, useCamera: true, maxTabSwitches: 3, autoSubmitOnViolation: true },
        },
      },
    } as any);

    jest.mocked(studentAssessmentsAPI.startAttempt).mockResolvedValue({
      data: {
        mode: "proctored_standard",
        submissionPolicy: "auto",
        startedAt: new Date(Date.now() - 60000).toISOString(),
        durationMinutes: 45,
        questions: [{ _id: "q1", question: "Reload test question", questionType: "MCQ", options: ["A", "B"] }],
      },
    } as any);

    jest.mocked(checkAssessmentFace).mockResolvedValue({ status: "matched" } as any);

    render(<Page params={Promise.resolve({ id: "exam-modes" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Enter Fullscreen" }));
    expect(await screen.findByText("Reload test question")).toBeInTheDocument();

    // Trigger page unload/reload events
    fireEvent(window, new Event("beforeunload"));
    fireEvent(window, new Event("blur"));
    fireEvent(document, new Event("visibilitychange"));

    // Verify submitAttempt was NOT called by the reload/unload lifecycle
    expect(studentAssessmentsAPI.submitAttempt).not.toHaveBeenCalled();
  });
});
