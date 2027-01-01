import type { ReactNode } from "react";
import { Page } from "../shared/Layout";
import { useReveal } from "../shared/reveal";
import { REPO_URL } from "../shared/site";

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="reveal border-t border-line py-8">
      <h2 className="display text-[19px] font-semibold">{title}</h2>
      <div className="mt-3 space-y-3 text-[15px] leading-relaxed text-muted [&_strong]:font-semibold [&_strong]:text-text">{children}</div>
    </section>
  );
}

export function Privacy() {
  useReveal();
  return (
    <Page>
      <article className="mx-auto max-w-3xl px-4 pb-28 pt-32 sm:px-6 sm:pt-40">
        <p className="rise text-[13px] font-semibold uppercase tracking-[0.2em] text-accent">Privacy</p>
        <h1 className="rise display mt-4 text-[36px] font-semibold leading-tight sm:text-[48px]">What we store, and why.</h1>
        <p className="rise mt-5 text-[17px] leading-relaxed text-muted">Kronos Flight keeps only what it needs to log your flights and show them to you and, if you choose, to others.</p>

        <div className="mt-12">
          <Block title="Your account">
            <p>
              Your <strong>email address</strong> and a password (stored hashed, never readable) to sign you in, and your <strong>pilot name</strong>. Anything else on your profile, such as a
              display name, home airport, bio or SimBrief username, is optional.
            </p>
          </Block>
          <Block title="Your flights">
            <p>
              While a flight is active, the desktop app sends the aircraft's <strong>position, altitude, speed and heading</strong> every few seconds, the flight's phases and times, and the
              landing data it measures. Screenshots are only uploaded when <strong>you</strong> add them to a flight.
            </p>
            <p>
              Your profile and each flight can be <strong>public or private</strong>. Private flights are only visible to you. Friends and teams see what you share with them.
            </p>
          </Block>
          <Block title="Problem reports">
            <p>
              Only when <strong>you</strong> send one: details of your PC and graphics card, the app's settings, your flight at that moment, the last errors and the app's log, linked to your
              account. Passwords, sign-in keys and email addresses are taken out, and you can read everything before you send it. Reports are used to fix problems and deleted after 90 days.
            </p>
          </Block>
          <Block title="Where it is stored">
            <p>
              Accounts and flights are stored with <strong>Supabase</strong> in the European Union (Ireland). Installers are downloaded from <strong>GitHub</strong>. We do not use
              advertising or tracking cookies on this site.
            </p>
          </Block>
          <Block title="Other services the app talks to">
            <p>
              Only for features you use: <strong>SimBrief</strong> (your SimBrief username, to load your plan), <strong>Planespotters.net</strong> (the aircraft registration, for a photo),
              <strong> VATSIM</strong> and <strong>IVAO</strong> (public traffic data) and map tile providers for the map.
            </p>
          </Block>
          <Block title="Deleting your data">
            <p>
              You can delete your account at any time under <strong>Settings → Account → Delete account</strong>. This removes your profile, all your flights and positions, your screenshots, your problem reports,
              friendships, team memberships and the teams you created.
            </p>
          </Block>
          <Block title="Questions">
            <p>
              Kronos Flight is open source. Questions or requests can be filed on{" "}
              <a href={`${REPO_URL}/issues`} className="text-accent hover:underline">
                GitHub
              </a>
              .
            </p>
          </Block>
        </div>
      </article>
    </Page>
  );
}
