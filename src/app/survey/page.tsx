import type { Metadata } from "next";
import SurveyCapture from "./SurveyCapture";

export const metadata: Metadata = {
  title: "Live capture study",
  robots: { index: false, follow: false },
};

export default function SurveyPage() {
  return (
    <main className="min-h-screen bg-[#f4f7f5] px-4 py-7 text-[#143a36] sm:py-12">
      <div className="mx-auto max-w-2xl">
        <header className="mb-6 flex items-center gap-3 border-b border-[#ceded8] pb-4">
          <span className="text-2xl font-bold tracking-tight">LiBot</span>
          <span className="border-l border-[#b7cec6] pl-3 text-sm">Live capture study</span>
        </header>
        <SurveyCapture />
      </div>
    </main>
  );
}
