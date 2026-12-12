import type { Metadata } from "next";
import AppLogo from "@/components/AppLogo";
import BrokerTourPreview from "./BrokerTourPreview";

export const metadata: Metadata = {
  title: "Broker survey preview | LiBot",
  robots: { index: false, follow: false },
};

export default function BrokerSurveyPage() {
  return (
    <main className="mx-auto min-h-screen w-full max-w-4xl px-4 py-7 sm:px-8 sm:py-12">
      <header className="mb-7 space-y-3">
        <AppLogo />
        <p className="pt-2 text-sm font-semibold">LiBot usability study · Broker task</p>
        <h1 className="text-3xl font-semibold tracking-tight">Manage tours</h1>
        <p className="max-w-2xl text-sm leading-relaxed">
          This is a read-only workspace with a fictional property and an illustrated panorama.
          No sign-in is needed, and nothing you do here changes a listing.
        </p>
        <p className="text-sm">Open <strong>Jaro Sample Apartment → Preview</strong>, then drag to look around the room.</p>
      </header>
      <BrokerTourPreview />
      <p className="mt-7 text-sm leading-relaxed">
        When you finish the task, return to the questionnaire link in your invitation.
      </p>
    </main>
  );
}
