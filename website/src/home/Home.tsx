import { useEffect, useState } from "react";
import { Page } from "../shared/Layout";
import { useReveal } from "../shared/reveal";
import { detectOs, type Os } from "../shared/releases";
import { Features } from "./Features";
import { Hero } from "./Hero";
import { ThemeCompare } from "./Media";
import { ScrollStory } from "./ScrollStory";
import { Companion, DownloadCta, Faq, Free, Steps } from "./Sections";

export function Home() {
  const [os, setOs] = useState<Os>("windows");
  useEffect(() => setOs(detectOs()), []);
  useReveal();
  return (
    <Page>
      <Hero />
      <ScrollStory />
      <Features />
      <Companion />
      <ThemeCompare />
      <Steps />
      <Free />
      <DownloadCta os={os} />
      <Faq />
      <div className="h-24" />
    </Page>
  );
}
