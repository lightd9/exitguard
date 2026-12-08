import { ArrowRight, ArrowUpRight, Play } from 'lucide-react';
import type { CSSProperties } from 'react';
import Brand, { ExitMark } from './Brand';
import { GlassCard } from './components/liquid-glass';
import { ExpandingArrowButton } from './components/motion/expanding-arrow-button';
import './landing.css';

declare global {
  interface Window {
    Supademo?: { open: (demoId: string) => void };
  }
}

const desktopTourId = 'cmxe44uql00c4ny226s75w8km';

function openDesktopTour() {
  if (window.Supademo?.open) {
    window.Supademo.open(desktopTourId);
  } else {
    // Keep the tour reachable if the SDK is still loading or blocked.
    window.location.assign(`https://app.supademo.com/demo/${desktopTourId}`);
  }
}

const steps = [
  { title: 'Bring your accounts together', description: 'Inspect GMTrade and Phoenix-backed accounts from one wallet. Phoenix and Solflare positions are counted once.' },
  { title: 'Find loose orders and gaps', description: 'Review loose TP/SL orders, missing or partial stops, and unavailable data before deciding what needs attention.' },
  { title: 'Manage the next action', description: 'Use the guided GMTrade exit and cleanup workflow, or open Phoenix and Solflare to manage their accounts.' },
];

const colours = ['#0a84ff', '#ff6b3d', '#30d158', '#ff375f', '#ffd60a', '#bf5af2'];

function Row({ shift, seconds, reverse = false }: { shift: number; seconds: number; reverse?: boolean }) {
  const pills = [...colours, ...colours].map((_, index) => colours[(index + shift) % colours.length]);
  return <div data-glass-marquee className="landing-glass-marquee" style={{ '--glass-marquee-duration': `${seconds}s`, animationDirection: reverse ? 'reverse' : undefined } as CSSProperties}>
    {[0, 1].map(half => <div key={half} className="landing-glass-marquee-half">
      {pills.map((colour, index) => <span key={index} className="landing-glass-pill" style={{ background: colour }} />)}
    </div>)}
  </div>;
}

const FADE = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 1" preserveAspectRatio="none"><linearGradient id="f"><stop offset="0" stop-opacity="0"/><stop offset=".1"/><stop offset=".9"/><stop offset="1" stop-opacity="0"/></linearGradient><rect width="100" height="1" fill="url(#f)"/></svg>',
)}")`;
const fade: CSSProperties = {
  maskImage: FADE,
  WebkitMaskImage: FADE,
  maskSize: '100% 100%',
  WebkitMaskSize: '100% 100%',
  maskRepeat: 'no-repeat',
  WebkitMaskRepeat: 'no-repeat',
};

function LandingStepCard({ step, index }: { step: (typeof steps)[number]; index: number }) {
  return <li className="landing-step-item">
    <GlassCard live role="group" aria-label={`${index + 1}. ${step.title}`} className="landing-step-card rounded-[26px]">
      <span className="landing-step-number">0{index + 1}</span>
      <h3>{step.title}</h3>
      <p>{step.description}</p>
    </GlassCard>
  </li>;
}

function OpenAppLink({ compact = false }: { compact?: boolean }) {
  return <a href="/app" className={`landing-open-app ${compact ? 'landing-open-app-compact' : ''}`}>{compact ? 'Open app' : 'Open ExitGuard'}<ArrowRight size={16} aria-hidden="true" /></a>;
}

function ExitIllustration() {
  return <div className="exit-illustration" aria-hidden="true">
    <span className="exit-orbit-tile orbit-solflare"><img src="/images/solflare-logo.svg" alt="" width="38" height="38" /></span>
    <span className="exit-orbit-tile orbit-gmtrade"><img src="/images/gmtrade-logo.svg" alt="" width="42" height="42" /></span>
    <span className="exit-orbit-tile orbit-sol"><svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M5 5h15l-3 4H2l3-4Zm-3 6h15l3 4H5l-3-4Zm3 6h15l-3 4H2l3-4Z" /></svg></span>
    <span className="exit-orbit-tile orbit-phoenix"><img src="/images/phoenix-logo.svg" alt="" width="24" height="26" /></span>
    <span className="exit-illustration-mark"><ExitMark /></span>
  </div>;
}

export default function LandingPage() {
  return <div className="landing-page">
    <a href="#landing-main" className="landing-skip-link">Skip to content</a>
    <header className="landing-header">
      <a href="/" aria-label="ExitGuard home"><Brand /></a>
      <nav aria-label="Main navigation"><a className="landing-how-link" href="#how-it-works">How it works</a><OpenAppLink compact /></nav>
    </header>

    <main id="landing-main">
      <section className="landing-hero" aria-labelledby="landing-title">
        <ExitIllustration />
        <h1 id="landing-title"><span>Your perps.</span> One workspace.</h1>
        <p>Universal perp management on Solana. Review positions, check protection, and find loose SL/TP orders.</p>
        <ExpandingArrowButton
          className="landing-hero-cta"
          accentClassName="landing-hero-cta-accent"
          labelClassName="landing-hero-cta-label"
          onClick={() => window.location.assign('/app')}
        >Open ExitGuard</ExpandingArrowButton>
        <span className="landing-demo-note">Explore the Demo without a wallet. Live capabilities vary by protocol.</span>
        <ul className="landing-venues" aria-label="Supported apps">
          <li><img src="/images/gmtrade-logo.svg" alt="" width="20" height="20" /><span>GMTrade</span></li>
          <li><img src="/images/phoenix-logo.svg" alt="" width="17" height="20" /><span>Phoenix Trade</span></li>
          <li><img src="/images/solflare-logo.svg" alt="" width="20" height="20" /><span>Solflare Perps</span></li>
        </ul>
      </section>

      <section className="landing-product" aria-labelledby="landing-product-title">
        <div className="landing-product-inner">
          <div className="landing-product-copy"><h2 id="landing-product-title">Find the loose ends.<br />Manage the full position.</h2><p>Bring GMTrade and Phoenix-backed accounts into one view. Inspect loose take-profit and stop-loss orders, uncovered positions, and protection that needs a second look.</p><p>Close and clean up GMTrade positions through a guided workflow. Review Phoenix accounts, including Solflare Perps, and open the venue for actions that need its trading interface.</p><p className="landing-capability-note">Phoenix and Solflare share the same underlying protocol. Shared positions are counted once. Missing data stays visible.</p></div>
          <figure className="landing-product-preview">
            <button type="button" className="landing-tour-preview" onClick={openDesktopTour} aria-label="Try the tour" aria-haspopup="dialog">
              <img src="/images/desktop-tour.webp" width="922" height="576" loading="lazy" alt="" />
              <span className="landing-tour-overlay">
                <span className="landing-tour-play"><Play size={24} fill="currentColor" aria-hidden="true" /></span>
                <span className="landing-tour-label">Try the tour<ArrowUpRight size={16} aria-hidden="true" /></span>
              </span>
            </button>
            <figcaption>ExitGuard desktop tour · Interactive demo</figcaption>
          </figure>
        </div>
      </section>

      <section id="how-it-works" className="landing-how" aria-labelledby="landing-how-title">
        <h2 id="landing-how-title">See what needs attention.</h2>
        <div className="landing-steps-stage">
          <div aria-hidden className="landing-steps-backdrop" style={fade}>
            <Row shift={0} seconds={40} />
            <Row shift={3} seconds={48} reverse />
          </div>
          <ol className="landing-steps">{steps.map((step, index) => <LandingStepCard key={step.title} step={step} index={index} />)}</ol>
        </div>
        <p className="landing-workflow-note">A loose order is a review signal, not proof of a protocol fault. Stop coverage does not guarantee execution. Your wallet approves every live action.</p>
      </section>

      <section className="landing-final" aria-labelledby="landing-final-title">
        <span className="landing-final-mark"><ExitMark /></span>
        <h2 id="landing-final-title">Your positions, in perspective.</h2>
        <p>Start with sample accounts. Explore positions, protection, and loose orders.</p>
        <OpenAppLink />
      </section>
    </main>

    <footer className="landing-footer"><span>ExitGuard <span className="landing-footer-divider">/</span> An independent perp management workspace on Solana.</span><nav aria-label="Resources"><a href="#how-it-works">How it works</a><a href="https://docs.gmtrade.xyz/about/trading" target="_blank" rel="noreferrer">GMTrade docs<ArrowUpRight size={13} aria-hidden="true" /></a><a href="https://docs.phoenix.trade/phoenix/matching-engine/take-profit-stop-loss" target="_blank" rel="noreferrer">Phoenix docs<ArrowUpRight size={13} aria-hidden="true" /></a></nav></footer>
  </div>;
}
