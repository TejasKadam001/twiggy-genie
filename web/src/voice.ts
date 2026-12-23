/** Speech in and out through the browser. Nothing is sent to Twiggy except the recognised text. */
interface Recognition {
  lang: string; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null; start(): void; stop(): void;
}
type Ctor = new () => Recognition;
const w = window as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor };
const Recogniser = w.SpeechRecognition ?? w.webkitSpeechRecognition;

export const canListen = Recogniser !== undefined;
export const canSpeak = 'speechSynthesis' in window;

export function listen(on: { text: (text: string, final: boolean) => void; end: () => void; error: (message: string) => void }): () => void {
  const recogniser = new Recogniser!();
  recogniser.lang = 'en-IN';
  recogniser.interimResults = true;
  recogniser.onresult = (e) => {
    const results = Array.from(e.results);
    on.text(results.map((r) => r[0]!.transcript).join(' '), results.every((r) => r.isFinal));
  };
  recogniser.onerror = (e) => on.error(e.error === 'not-allowed' ? 'Allow the microphone in your browser to speak your order.' : 'I did not catch that. Try again.');
  recogniser.onend = on.end;
  recogniser.start();
  return () => recogniser.stop();
}

export function speak(text: string): void {
  speechSynthesis.cancel();
  const words = new SpeechSynthesisUtterance(text.replace(/₹([\d,]+)/g, '$1 rupees').replace(/(\d+) x /g, '$1 '));
  words.lang = 'en-IN';
  words.voice = speechSynthesis.getVoices().find((v) => v.lang === 'en-IN') ?? null;
  speechSynthesis.speak(words);
}
export const hush = (): void => { if (canSpeak) speechSynthesis.cancel(); };
