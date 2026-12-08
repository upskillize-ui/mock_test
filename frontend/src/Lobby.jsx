import { useEffect, useRef, useState } from "react";

/**
 * Lobby — the pre-join "green room" (Interview Room, Phase A).
 *
 * ONE permission moment: a single getUserMedia({audio, video}) call, made only AFTER
 * the learner has read our own pre-prompt card explaining what each device is for.
 * The browser's own permission dialog is never the first thing they see.
 *
 * PRIVACY (non-negotiable):
 *   The camera stream is LOCAL ONLY. It is rendered into a muted <video> for preview
 *   and NEVER recorded, captured to canvas, uploaded, or transmitted. There is no
 *   MediaRecorder on the video track anywhere in this file.
 *   The mic stream here is used ONLY to drive a live level meter (so the learner can
 *   see their mic works). It is torn down before Join; answer capture happens later,
 *   through the existing STT pipeline (transcribe-and-discard), untouched.
 *
 * NEVER HARD-BLOCK: if the learner denies video we continue audio-only; if they deny
 * everything we still let them join in TYPE-ONLY mode. The interview always happens.
 *
 * onJoin({ mic, camera }) — we hand the room the CHOICES, not the streams. The room
 * re-acquires devices itself, so the existing voice pipeline is not disturbed.
 *
 * MODE (`sessionMode`, from the lobby picker) decides what this room may even ASK for:
 *   TEXT  — the green room does not render. There is no permission moment, because we do
 *           not request a permission the mode cannot use: asking a typing student for
 *           their microphone is a scary browser dialog charged against our credibility in
 *           exchange for nothing. This is a HARD guarantee, not a default — getUserMedia
 *           is unreachable on this path, which is what makes acceptance (e) true rather
 *           than merely usually-true.
 *   AUDIO — unchanged: mic prompt, 5s mic test, camera offered.
 *   VIDEO — the camera is part of the choice they already made, so the camera-first
 *           request is the default rather than the secondary option.
 */

const IQ = {
  navy: "#0B1628", navy2: "#1a2744", teal: "#00C4A0", gold: "#C8992A", orange: "#E8521A",
  sans: "var(--rd-font-body, Inter, -apple-system, 'Segoe UI', sans-serif)",
  mono: "'DM Mono', 'SFMono-Regular', Menlo, monospace",
};

const Icon = ({ d, size = 18, ...p }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>{d}</svg>
);
const IconMic = (p) => <Icon {...p} d={<><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0" /><line x1="12" y1="17" x2="12" y2="22" /></>} />;
const IconMicOff = (p) => <Icon {...p} d={<><line x1="2" y1="2" x2="22" y2="22" /><path d="M9 9v3a3 3 0 0 0 5.1 2.1" /><path d="M15 9.3V5a3 3 0 0 0-5.9-.7" /><path d="M5 10a7 7 0 0 0 10.7 6" /><line x1="12" y1="19" x2="12" y2="22" /></>} />;
const IconCam = (p) => <Icon {...p} d={<><path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" /></>} />;
const IconCamOff = (p) => <Icon {...p} d={<><line x1="2" y1="2" x2="22" y2="22" /><path d="M16 16H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2" /><path d="M10 5h4a2 2 0 0 1 2 2v3l5-3.5v9" /></>} />;
const IconKeyboard = (p) => <Icon {...p} d={<><rect x="2" y="6" width="20" height="12" rx="2" /><line x1="8" y1="14" x2="16" y2="14" /><line x1="6" y1="10" x2="6" y2="10" /><line x1="10" y1="10" x2="10" y2="10" /><line x1="14" y1="10" x2="14" y2="10" /><line x1="18" y1="10" x2="18" y2="10" /></>} />;

// Pre-flight mic check (item 5). The 5-second "we heard" test runs entirely in the browser,
// BEFORE Join — no session exists yet, so it never touches the backend and never creates any
// state (item 2). The platform SpeechRecognition gives us the words where the browser has it;
// where it does not, the level meter still proves the mic works, just without a transcript.
const PREFLIGHT_SR = typeof window !== "undefined"
  && (window.SpeechRecognition || window.webkitSpeechRecognition);
const MIC_TEST_MS = 5000;          // the 5-second test window
const NOISE_FLOOR_RMS = 0.045;     // ambient RMS above this (between words) reads as "noisy"

// [PENDING LEGAL REVIEW] — draft lobby consent copy. Do not ship without legal sign-off.
//
// QA-04: consent copy names the devices the mode actually uses, and no others. AUDIO used
// to read the camera sentence too, which is not a wording slip — it is asking 2,500
// students to consent to a device this mode never opens.
const CONSENT_COPY_MIC =
  "Your mic converts answers to text — audio is never stored. You can type instead at any time.";
const CONSENT_COPY_MIC_CAMERA =
  "Your mic converts answers to text — audio is never stored. Your camera stays on your " +
  "device — never recorded or uploaded. You can type instead at any time.";
// [PENDING LEGAL REVIEW] — shown only when the camera is part of the choice, i.e. VIDEO.
const CONSENT_COPY_CAMERA =
  "During the interview, InterviewIQ notices attention cues (like looking away) on your " +
  "device to coach your interview presence. No video is recorded.";
// [PENDING LEGAL REVIEW] — QA-06. TEXT had NO consent copy at all: the whole panel sat
// inside the non-TEXT branch, so a typing student saw a device reassurance and nothing
// about what happens to what they write. That is the larger half of QA-06 — the draft
// marker was at least visible; this was simply missing. Mirrors the retention and deletion
// wording of the setup-screen notice, minus the devices this mode does not have.
const CONSENT_COPY_TEXT =
  "Your typed answers are processed to generate your feedback and scorecard. Your " +
  "transcript and report are retained for a limited period, and you can download or " +
  "delete your data any time from Settings.";

export default function Lobby({ name, role, onJoin, sessionMode = "AUDIO" }) {
  const isText = sessionMode === "TEXT";
  const isVideo = sessionMode === "VIDEO";
  const [phase, setPhase] = useState("ask");     // ask | ready
  const [mic, setMic] = useState(false);
  const [camera, setCamera] = useState(false);
  const [level, setLevel] = useState(0);         // 0..1 mic meter
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // Pre-flight mic check (item 5).
  const [testState, setTestState] = useState("idle");  // idle | testing | result
  const [heardText, setHeardText] = useState("");       // verbatim transcript of the 5s test
  const [noisy, setNoisy] = useState(false);            // measured ambient noise floor is high
  const [micOk, setMicOk] = useState(false);            // they confirmed "sounds right"

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const ctxRef = useRef(null);
  const rafRef = useRef(null);
  // Mic-check refs: the recogniser, its 5s timer, and the loud/quiet extremes seen while
  // testing (peak proves they were heard; the quiet floor estimates the room noise).
  const recogRef = useRef(null);
  const testTimerRef = useRef(null);
  const testingRef = useRef(false);
  const peakRef = useRef(0);
  const floorRef = useRef(1);

  // ── Teardown. Called before Join and on unmount: the lobby must not hold the
  // camera or mic open once the room takes over.
  const teardown = () => {
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    if (ctxRef.current) { try { ctxRef.current.close(); } catch { /* noop */ } ctxRef.current = null; }
    if (testTimerRef.current) { clearTimeout(testTimerRef.current); testTimerRef.current = null; }
    testingRef.current = false;
    const rec = recogRef.current; recogRef.current = null;
    if (rec) { try { rec.onresult = null; rec.stop(); } catch { /* noop */ } }
    const s = streamRef.current;
    if (s) { try { s.getTracks().forEach(t => t.stop()); } catch { /* noop */ } streamRef.current = null; }
    if (videoRef.current) videoRef.current.srcObject = null;
  };
  useEffect(() => teardown, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Live mic level meter — proves the mic works before they commit.
  const startMeter = (stream) => {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      ctxRef.current = ctx;
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const tick = () => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / buf.length);
        setLevel(Math.min(1, rms * 5));
        // While the 5s test runs, track the loudest frame (proves they were heard) and the
        // quietest (a proxy for the room's noise floor — silence between words).
        if (testingRef.current) {
          if (rms > peakRef.current) peakRef.current = rms;
          if (rms < floorRef.current) floorRef.current = rms;
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch { /* the meter is a nicety — never block the join on it */ }
  };

  // THE single permission moment.
  const request = async (wantCamera) => {
    setBusy(true);
    setNotice("");
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setNotice("This browser can't reach your mic or camera. You can still type your answers.");
      setMic(false); setCamera(false); setPhase("ready"); setBusy(false);
      return;
    }
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia(
        wantCamera ? { audio: true, video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" } }
          : { audio: true }
      );
    } catch {
      // Denied both, or the device is unavailable. If they asked for camera+mic, try
      // mic alone before giving up — a camera denial must not cost them the mic.
      if (wantCamera) {
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
        catch { stream = null; }
        if (stream) setNotice("Camera unavailable — continuing with mic only. You can still type any answer.");
      }
    }

    if (!stream) {
      // Never hard-block: they can always join and type.
      setNotice("No mic or camera access. You can still do the full interview by typing.");
      setMic(false); setCamera(false); setPhase("ready"); setBusy(false);
      return;
    }

    streamRef.current = stream;
    const hasVideo = stream.getVideoTracks().length > 0;
    const hasAudio = stream.getAudioTracks().length > 0;
    setMic(hasAudio);
    setCamera(hasVideo);
    if (hasAudio) startMeter(stream);
    setPhase("ready");
    setBusy(false);
  };

  // Attach the preview once the <video> exists.
  useEffect(() => {
    if (phase === "ready" && camera && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [phase, camera]);

  // ── The 5-second mic test (item 5) ──
  // Records for 5s in the browser, shows the running transcript, then "We heard: '…'.
  // Sound right?". Also measures the room's noise floor. Entirely local — no session, no
  // backend, nothing stored — so it can run before Join without breaking item 2.
  const finishMicTest = () => {
    testingRef.current = false;
    if (testTimerRef.current) { clearTimeout(testTimerRef.current); testTimerRef.current = null; }
    const rec = recogRef.current; recogRef.current = null;
    if (rec) { try { rec.onresult = null; rec.stop(); } catch { /* noop */ } }
    // A quiet floor that is still loud means a noisy room. Guard the all-silent case
    // (floorRef never updated) so "no mic input at all" doesn't read as noise.
    setNoisy(peakRef.current > 0.02 && floorRef.current > NOISE_FLOOR_RMS);
    setTestState("result");
  };

  const startMicTest = () => {
    if (!mic) return;
    setMicOk(false);
    setHeardText("");
    setNoisy(false);
    peakRef.current = 0; floorRef.current = 1;
    testingRef.current = true;
    setTestState("testing");
    if (PREFLIGHT_SR) {
      let rec;
      try { rec = new PREFLIGHT_SR(); } catch { rec = null; }
      if (rec) {
        try { rec.lang = "en-IN"; rec.interimResults = true; rec.continuous = true; } catch { /* noop */ }
        rec.onresult = (e) => {
          let text = "";
          for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
          setHeardText(text);   // verbatim
        };
        rec.onerror = () => { /* the level meter still carries the test */ };
        recogRef.current = rec;
        try { rec.start(); } catch { recogRef.current = null; }
      }
    }
    testTimerRef.current = setTimeout(finishMicTest, MIC_TEST_MS);
  };

  const soundsRight = () => { setMicOk(true); setTestState("idle"); };

  const typeOnly = () => { teardown(); setMic(false); setCamera(false); setTestState("idle"); setPhase("ready"); };

  const join = () => {
    teardown();                       // hand the devices back before the room takes them
    onJoin({ mic, camera });
  };

  const initial = (name || "You").trim().charAt(0).toUpperCase() || "Y";

  // ── TEXT: there is no green room, because there is nothing to check. ─────────
  // This returns BEFORE any control that could call `request()`, so getUserMedia is not
  // merely un-clicked on this path — it is unreachable. A typing student sees no browser
  // permission dialog at all, which is the promise (B2), not a default we hope holds.
  if (isText) {
    return (
      <div style={{ fontFamily: IQ.sans, width: "100%", boxSizing: "border-box",
        background: "var(--iq-glass)", border: "1px solid var(--iq-border)", borderRadius: 26, boxShadow: "0 18px 50px rgba(0,0,0,.12), inset 0 1px 0 rgba(255,255,255,.2)", WebkitBackdropFilter: "blur(34px) saturate(160%)", backdropFilter: "blur(34px) saturate(160%)", color: "var(--iq-ink)", display: "flex",
        alignItems: "center", justifyContent: "center", padding: "28px 20px" }}>
        <div style={{ width: "100%", maxWidth: 560, textAlign: "center" }}>
          <div style={{ fontSize: 24, fontWeight: 600 }}>Ready to join?</div>
          <div style={{ fontSize: 13, color: "var(--iq-dim)", marginTop: 5 }}>
            {role ? `${role} interview` : "Interview"} — you're answering by typing.
          </div>

          <div style={{ margin: "22px 0", padding: "18px 20px", borderRadius: 12,
            background: "var(--iq-glass-strong)", border: "1px solid var(--iq-border)",
            display: "flex", alignItems: "center", gap: 12, textAlign: "left" }}>
            <IconKeyboard size={22} style={{ color: "var(--iq-accent)", flexShrink: 0 }} />
            <div style={{ fontSize: 13, color: "var(--iq-ink)", lineHeight: 1.5 }}>
              {/* QA-03: this used to promise "Every question is timed the same way" — which
                  was true, and was the problem: an identical clock in a mode you READ is not
                  an identical experience. TEXT deadlines now count only true inactivity, so
                  the promise the copy makes is the one the room keeps. */}
              No microphone needed, so we won't ask for one. Your interviewer's questions
              appear as text, and you'll type your answers. Take the time you need to think
              and type — your session length is the only clock. You're scored on what you
              say, not how you said it.
            </div>
          </div>

          {/* QA-06: what happens to what they type. TEXT had no consent copy at all. */}
          <div style={{ margin: "0 0 20px", padding: "14px 16px", borderRadius: 12,
            background: "var(--iq-glass-strong)", border: "1px solid var(--iq-border)",
            textAlign: "left" }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>Before you join</div>
            <p style={{ fontSize: 12.5, lineHeight: 1.6, color: "var(--iq-dim)", margin: 0 }}>
              {CONSENT_COPY_TEXT}
            </p>
            {import.meta.env?.DEV && (
              <div style={{ fontSize: 10, color: "var(--iq-soft)", marginTop: 9, fontFamily: IQ.mono }}>
                DRAFT NOTICE — PENDING LEGAL REVIEW
              </div>
            )}
          </div>

          <button onClick={() => onJoin({ mic: false, camera: false })}
            style={{ ...btnPrimary, justifyContent: "center", fontSize: 15 }}>
            Join interview
          </button>
        </div>
      </div>
    );
  }

  return (
    // No negative margin. This used to carry `margin: -24px -28px` to bleed the navy out
    // through a padded app shell — but the lobby is rendered straight into the page now,
    // there is no padding left to cancel, and those numbers were pulling the whole screen
    // 28px off both edges and putting a horizontal scrollbar on the pre-flight at every
    // width. Full bleed is what a plain 100%-wide block already does here.
    <div style={{ fontFamily: IQ.sans, width: "100%", boxSizing: "border-box",
      background: "var(--iq-glass)", border: "1px solid var(--iq-border)", borderRadius: 26, boxShadow: "0 18px 50px rgba(0,0,0,.12), inset 0 1px 0 rgba(255,255,255,.2)", WebkitBackdropFilter: "blur(34px) saturate(160%)", backdropFilter: "blur(34px) saturate(160%)", color: "var(--iq-ink)", display: "flex", alignItems: "center",
      justifyContent: "center", padding: "28px 20px" }}>
      <div style={{ width: "100%", maxWidth: 900 }}>
        <div style={{ textAlign: "center", marginBottom: 22 }}>
          <div style={{ fontSize: 24, fontWeight: 600 }}>Ready to join?</div>
          <div style={{ fontSize: 13, color: "var(--iq-dim)", marginTop: 5 }}>
            {role ? `${role} interview` : "Interview"} — check your setup before you go in.
          </div>
        </div>

        <div style={{ display: "flex", gap: 22, flexWrap: "wrap", alignItems: "stretch", justifyContent: "center" }}>
          {/* ── Preview tile ── */}
          <div style={{ flex: "1 1 380px", minWidth: 300, maxWidth: 520 }}>
            <div style={{ position: "relative", aspectRatio: "4 / 3", borderRadius: 14, overflow: "hidden",
              background: "#0a1220", border: "1px solid rgba(255,255,255,.10)",
              display: "flex", alignItems: "center", justifyContent: "center" }}>
              {camera ? (
                // LOCAL ONLY. Muted, never recorded, never uploaded.
                <video ref={videoRef} autoPlay muted playsInline
                  style={{ width: "100%", height: "100%", objectFit: "cover", transform: "scaleX(-1)" }} />
              ) : (
                <div style={{ width: 92, height: 92, borderRadius: "50%", background: IQ.navy2,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  fontSize: 34, fontWeight: 800, color: "rgba(255,255,255,.85)",
                  border: "1px solid rgba(255,255,255,.12)" }}>{initial}</div>
              )}
              {/* QA-04: "CAMERA OFF" is only news in a mode that expected one to be on. */}
              {isVideo && phase === "ready" && !camera && (
                <div style={{ position: "absolute", bottom: 10, left: 12, fontSize: 11,
                  color: "rgba(255,255,255,.5)", fontFamily: IQ.mono }}>CAMERA OFF</div>
              )}
            </div>

            {phase === "ready" && (
              <>
                {/* Device toggles */}
                <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 14 }}>
                  <button onClick={() => (mic ? (setMic(false), setTestState("idle"), setMicOk(false)) : request(camera))}
                    aria-pressed={mic} aria-label={mic ? "Turn mic off" : "Turn mic on"}
                    style={pill(mic)}>{mic ? <IconMic /> : <IconMicOff />}</button>
                  {/* QA-04: a camera toggle in AUDIO is an offer to open a device the mode
                      does not use — and it called request(true), so pressing it prompted. */}
                  {isVideo && (
                    <button onClick={() => (camera ? setCamera(false) : request(true))}
                      aria-pressed={camera} aria-label={camera ? "Turn camera off" : "Turn camera on"}
                      style={pill(camera)}>{camera ? <IconCam /> : <IconCamOff />}</button>
                  )}
                </div>

                {/* Mic check (item 5). Skipped entirely in text mode — with the mic off
                    there is nothing to check. */}
                <div style={{ marginTop: 14, textAlign: "center" }}>
                  <div style={{ fontSize: 12, color: "var(--iq-dim)", marginBottom: 7 }}>
                    {!mic ? "Mic is off — you can type your answers."
                      : testState === "testing" ? "Listening… say a full sentence."
                      : micOk ? "Mic check passed — you're good to go."
                      : "Say something — the bar should move."}
                  </div>
                  <div style={{ height: 6, borderRadius: 3, background: "var(--iq-line)", overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${Math.round((mic ? level : 0) * 100)}%`,
                      background: micOk ? IQ.teal : IQ.gold, transition: "width .08s linear" }} />
                  </div>

                  {mic && testState === "idle" && !micOk && (
                    <button onClick={startMicTest} style={{ ...btnGhost, width: "auto", margin: "12px auto 0", padding: "9px 16px", fontSize: 13 }}>
                      <IconMic size={15} /> Test my mic (5s)
                    </button>
                  )}

                  {mic && testState === "testing" && (
                    <div style={{ marginTop: 12, fontSize: 13, color: "var(--iq-ink)",
                      minHeight: 20, textAlign: "left", padding: "8px 12px", borderRadius: 8,
                      background: "rgba(0,196,160,.10)", border: "1px solid rgba(0,196,160,.30)" }}>
                      <span style={{ color: "var(--iq-accent)", fontSize: 11, fontWeight: 700, letterSpacing: ".08em", marginRight: 8 }}>YOU</span>
                      {heardText || <span style={{ color: "var(--iq-dim)" }}>listening…</span>}
                    </div>
                  )}

                  {mic && testState === "result" && (
                    <div style={{ marginTop: 12 }}>
                      <div style={{ fontSize: 13, color: "var(--iq-ink)", lineHeight: 1.5, textAlign: "left",
                        padding: "10px 12px", borderRadius: 8, background: "var(--iq-glass-strong)",
                        border: "1px solid var(--iq-border)" }}>
                        {PREFLIGHT_SR
                          ? (heardText
                              ? <>We heard: <span style={{ fontWeight: 600, color: "var(--iq-accent)" }}>&ldquo;{heardText}&rdquo;</span>. Sound right?</>
                              : <>We didn&apos;t catch any words — check your mic is close, then try again.</>)
                          : (peakRef.current > 0.02
                              ? <>Your mic is picking you up clearly.</>
                              : <>We couldn&apos;t hear you — check your mic is close, then try again.</>)}
                      </div>
                      {noisy && (
                        <div style={{ marginTop: 8, fontSize: 12, color: "#B07D12", lineHeight: 1.5, textAlign: "left" }}>
                          Your surroundings are quite noisy — a quieter spot will help the interviewer hear you.
                        </div>
                      )}
                      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                        <button onClick={soundsRight} style={{ ...btnPrimary, width: "auto", flex: "1 1 auto", padding: "9px 14px", fontSize: 13, justifyContent: "center" }}>Sounds right</button>
                        <button onClick={startMicTest} style={{ ...btnGhost, width: "auto", flex: "1 1 auto", padding: "9px 14px", fontSize: 13, justifyContent: "center" }}>Try again</button>
                        <button onClick={typeOnly} style={{ ...btnGhost, width: "auto", flex: "1 1 auto", padding: "9px 14px", fontSize: 13, justifyContent: "center" }}>Switch to typing</button>
                      </div>
                    </div>
                  )}

                  {/* Range guidance (item 11). */}
                  {mic && (
                    <div style={{ marginTop: 12, fontSize: 11.5, color: "var(--iq-dim)", lineHeight: 1.5 }}>
                      Best within arm&apos;s reach of your mic, in a quiet room.
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {/* ── Consent / join panel ── */}
          <div style={{ flex: "1 1 320px", minWidth: 280, maxWidth: 380, display: "flex",
            flexDirection: "column", justifyContent: "center" }}>
            <div style={{ background: "var(--iq-glass-strong)", border: "1px solid var(--iq-border)",
              borderRadius: 14, padding: "18px 18px" }}>
              <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>Before you join</div>
              <p style={{ fontSize: 13, lineHeight: 1.65, color: "var(--iq-ink)", margin: 0 }}>
                {isVideo ? CONSENT_COPY_MIC_CAMERA : CONSENT_COPY_MIC}
              </p>
              {/* QA-04: the attention-cue copy is about a camera, so it belongs to the mode
                  that has one. AUDIO showed it on every pre-flight. */}
              {isVideo && (phase === "ask" || camera) && (
                <p style={{ fontSize: 12.5, lineHeight: 1.6, color: "var(--iq-dim)", marginTop: 10 }}>
                  {CONSENT_COPY_CAMERA}
                </p>
              )}
              {/* QA-06: dev-only. This is a note to ourselves that the copy above has not
                  cleared legal — a student reading "PENDING LEGAL REVIEW" under a consent
                  notice learns nothing except that we are not sure. The copy itself is
                  unchanged and STILL PENDING: this hides the marker, not the obligation. */}
              {import.meta.env?.DEV && (
                <div style={{ fontSize: 10, color: "var(--iq-soft)", marginTop: 10, fontFamily: IQ.mono }}>
                  DRAFT NOTICE — PENDING LEGAL REVIEW
                </div>
              )}

              {phase === "ask" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 16 }}>
                  {/* QA-04: the camera request belongs to the camera mode. AUDIO's primary,
                      highlighted CTA used to be "Allow mic & camera" — so the default path
                      through an AUDIO pre-flight raised a real camera permission prompt and
                      opened the device. The mode contract is mic only; "Mic only" as a
                      SECONDARY option is not the same promise as never asking. */}
                  {isVideo ? (
                    <>
                      <button onClick={() => request(true)} disabled={busy} style={btnPrimary}>
                        <IconCam size={16} /> Allow mic &amp; camera
                      </button>
                      {/* NEVER HARD-BLOCK holds even in VIDEO: they picked a camera mode, but a
                          denied or broken camera must never cost them the interview. */}
                      <button onClick={() => request(false)} disabled={busy} style={btnGhost}>
                        <IconMic size={16} /> Continue without camera
                      </button>
                    </>
                  ) : (
                    <button onClick={() => request(false)} disabled={busy} style={btnPrimary}>
                      <IconMic size={16} /> Allow mic
                    </button>
                  )}
                  <button onClick={typeOnly} disabled={busy} style={btnGhost}>
                    <IconKeyboard size={16} /> Type instead
                  </button>
                </div>
              ) : (
                <button onClick={join} style={{ ...btnPrimary, marginTop: 16, justifyContent: "center" }}>
                  Join interview
                </button>
              )}

              {notice && (
                <div style={{ marginTop: 12, fontSize: 12, lineHeight: 1.55, color: "#B07D12" }}>{notice}</div>
              )}
              {phase === "ready" && !mic && !camera && (
                <div style={{ marginTop: 10, fontSize: 12, color: "var(--iq-dim)" }}>
                  Joining in <strong style={{ color: "var(--iq-ink)" }}>type-only</strong> mode — every question can be typed.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const pill = (on) => ({
  display: "inline-flex", alignItems: "center", justifyContent: "center",
  width: 46, height: 46, borderRadius: "50%", cursor: "pointer",
  border: "1px solid " + (on ? "color-mix(in srgb, var(--iq-ink) 18%, transparent)" : IQ.orange),
  background: on ? "var(--iq-glass-strong)" : IQ.orange,
  color: on ? "var(--iq-ink)" : "#fff", transition: "all .15s",
});

// Same pill buttons as the rest of the LMS: accent gradient + glass ghost.
const btnPrimary = {
  display: "flex", alignItems: "center", gap: 8, width: "100%", minHeight: 46, padding: "0 18px",
  borderRadius: 999, border: "none", color: "var(--iq-accent-ink)",
  background: "radial-gradient(70% 120% at 0% 40%, color-mix(in srgb, #fff 34%, transparent), transparent 70%), linear-gradient(120deg, var(--iq-accent), color-mix(in srgb, var(--iq-accent) 86%, #fff))",
  boxShadow: "0 6px 18px rgba(var(--iq-accent-rgb), .32)",
  fontSize: 14.5, fontWeight: 700, cursor: "pointer", fontFamily: IQ.sans,
};
const btnGhost = {
  display: "flex", alignItems: "center", gap: 8, width: "100%", minHeight: 46, padding: "0 18px",
  borderRadius: 999, border: "1px solid color-mix(in srgb, var(--iq-ink) 18%, transparent)", background: "var(--iq-glass-strong)",
  color: "var(--iq-ink)", fontSize: 14.5, fontWeight: 600, cursor: "pointer", fontFamily: IQ.sans,
};
