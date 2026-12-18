/* =====================================================================
   Anteprima di installazione con Runway (Supabase Edge Function)

   Riceve dalla scheda della pratica due foto (il punto del cantiere e il
   prodotto) e chiede a Runway un'immagine realistica del prodotto già
   installato. La chiave di Runway sta SOLO qui, tra i segreti delle Edge
   Functions (RUNWAYML_API_SECRET): non va mai messa in index.html.

   Chi può usarla: solo chi è entrato nell'app come amministratore
   (lo controlla la funzione mio_ruolo() creata da supabase/setup.sql).
   Ogni immagine consuma crediti del progetto Runway.

   Come si pubblica: vedi supabase/functions/anteprima-posa/LEGGIMI.md
   ===================================================================== */
import RunwayML, { TaskFailedError, TaskTimedOutError } from "npm:@runwayml/sdk@4.32.0";
import { encodeBase64 } from "jsr:@std/encoding@^1/base64";

/* Modello e formati: https://docs.dev.runwayml.com/api.md (POST /v1/text_to_image).
   I formati sono quelli da 1K accettati da nano_banana_2.1: se si cambia modello
   vanno ricontrollati, perché ogni modello ha i suoi. */
const MODELLO = "nano_banana_2.1";
const FORMATI = [
  "1024:1024", "848:1264", "1264:848", "896:1200", "1200:896",
  "928:1152", "1152:928", "768:1376", "1376:768", "1584:672",
] as const;
type Formato = typeof FORMATI[number];

/* Una Edge Function ha circa 150 secondi per rispondere: si aspetta Runway per
   110 secondi, poi si risponde «in corso» e l'app richiama con l'id del lavoro. */
const ATTESA_MS = 110_000;
const MAX_DATA_URI = 5 * 1024 * 1024;   // limite di Runway per le immagini in base64
const TAG_RUNWAY = "app:gestione-pose,funzione:anteprima-posa";   // per i report di consumo, niente dati dei clienti

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const risposta = (status: number, corpo: Record<string, unknown>) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const errore = (status: number, messaggio: string, extra: Record<string, unknown> = {}) =>
  risposta(status, { stato: "errore", messaggio, ...extra });

class Rifiuto extends Error {}

/* Il formato di Runway con le proporzioni più vicine alla foto del cantiere,
   così l'immagine non viene ritagliata. */
export function formatoPiuVicino(larghezza: number, altezza: number): Formato {
  const r = Math.log(larghezza / altezza);
  let migliore: Formato = FORMATI[0], dist = Infinity;
  for (const f of FORMATI) {
    const [w, h] = f.split(":").map(Number);
    const d = Math.abs(Math.log(w / h) - r);
    if (d < dist) { dist = d; migliore = f; }
  }
  return migliore;
}

export function componiPrompt(nomeProdotto: string, posizione: string): string {
  const prodotto = nomeProdotto ? ` (${nomeProdotto})` : "";
  const dove = posizione || "where an installer would normally mount it in this room or on this wall";
  return [
    "Photorealistic edit of @cantiere (the first image), a photo of the place where a product will be installed.",
    `Install the product shown in @prodotto (the second image)${prodotto} as a professional installer would:`,
    "true-to-life size and mounting, correct perspective, and light, shadows and colours matching @cantiere.",
    `Placement (the installer's note, it may be in Italian): ${dove}.`,
    "Keep everything else in @cantiere exactly as it is: same framing, walls, furniture, people and objects.",
    "Do not add text, logos or watermarks.",
  ].join(" ");
}

function immagine(v: unknown, nome: string): string {
  if (typeof v !== "string" || !/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v))
    throw new Rifiuto(`La foto ${nome} deve essere un'immagine JPEG, PNG o WebP.`);
  if (v.length > MAX_DATA_URI) throw new Rifiuto(`La foto ${nome} è troppo grande (massimo 5 MB).`);
  return v;
}
function testo(v: unknown, max: number): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

async function ruoloUtente(req: Request): Promise<string | null> {
  const auth = req.headers.get("Authorization") ?? "";
  const url = Deno.env.get("SUPABASE_URL");
  const apikey = Deno.env.get("SUPABASE_ANON_KEY") ?? req.headers.get("apikey") ?? "";
  if (!auth.startsWith("Bearer ") || !url) return null;
  const r = await fetch(`${url}/rest/v1/rpc/mio_ruolo`, {
    method: "POST",
    headers: { apikey, Authorization: auth, "Content-Type": "application/json" },
    body: "{}",
  });
  if (!r.ok) return null;
  const ruolo = await r.json().catch(() => null);
  return typeof ruolo === "string" ? ruolo : null;
}

/* Gli indirizzi dei risultati di Runway scadono in 24-48 ore: l'immagine si
   scarica qui e torna all'app, che la salva tra gli allegati della pratica. */
async function scarica(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`download ${r.status}`);
  const tipo = (r.headers.get("Content-Type") ?? "image/png").split(";")[0];
  return `data:${tipo};base64,${encodeBase64(new Uint8Array(await r.arrayBuffer()))}`;
}

async function gestisci(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return errore(405, "Usa POST.");

  const chiave = Deno.env.get("RUNWAYML_API_SECRET");
  if (!chiave) return errore(500, "Manca la chiave di Runway: aggiungi RUNWAYML_API_SECRET ai segreti delle Edge Functions di Supabase.");

  const ruolo = await ruoloUtente(req);
  if (!ruolo) return errore(401, "Accesso non valido: esci e rientra nell'app.");
  if (ruolo !== "admin") return errore(403, "Solo l'amministratore può creare anteprime.");

  let corpo: Record<string, unknown>;
  try { corpo = await req.json(); } catch { return errore(400, "Richiesta non valida."); }

  const runway = new RunwayML({ apiKey: chiave });
  let taskId: string | undefined;
  try {
    let lavoro;
    if (typeof corpo.taskId === "string") {
      /* l'app richiama per un lavoro già partito: si riprende ad aspettare, senza rifarlo */
      if (!/^[0-9a-f-]{36}$/i.test(corpo.taskId)) throw new Rifiuto("Codice del lavoro non valido.");
      taskId = corpo.taskId;
      lavoro = runway.tasks.retrieve(taskId);
    } else {
      const cantiere = immagine(corpo.cantiere, "del cantiere");
      const prodotto = immagine(corpo.prodotto, "del prodotto");
      const w = Number(corpo.larghezza), h = Number(corpo.altezza);
      if (!(w > 0 && h > 0 && w <= 20000 && h <= 20000)) throw new Rifiuto("Dimensioni della foto del cantiere mancanti.");
      if (w / h > 4 || h / w > 4) throw new Rifiuto("La foto del cantiere è troppo stretta e lunga: usane una meno panoramica.");
      lavoro = runway.textToImage.create({
        model: MODELLO,
        promptText: componiPrompt(testo(corpo.nomeProdotto, 120), testo(corpo.posizione, 500)),
        ratio: formatoPiuVicino(w, h),
        referenceImages: [{ uri: cantiere, tag: "cantiere" }, { uri: prodotto, tag: "prodotto" }],
      }, { headers: { "X-Runway-Tags": TAG_RUNWAY } });
      taskId = (await lavoro).id;
    }
    const finito = await lavoro.waitForTaskOutput({ timeout: ATTESA_MS, abortSignal: req.signal });
    const url = finito.output?.[0];
    if (!url) return errore(502, "Runway ha finito ma non ha restituito un'immagine.", { taskId });
    try {
      return risposta(200, { stato: "pronto", taskId, immagine: await scarica(url) });
    } catch (e) {
      console.error("anteprima-posa: download non riuscito", taskId, e);
      return errore(502, "Immagine pronta ma non scaricata: premi «Controlla di nuovo».", { stato: "in_corso", taskId });
    }
  } catch (e) {
    if (e instanceof Rifiuto) return errore(400, e.message);
    if (e instanceof TaskTimedOutError)
      return risposta(202, { stato: "in_corso", taskId, messaggio: "Runway sta ancora lavorando: premi «Controlla di nuovo» tra poco." });
    if (e instanceof TaskFailedError) {
      const d = e.taskDetails as { status?: string; failure?: string; failureCode?: string };
      const motivo = d.status === "CANCELLED" ? "il lavoro è stato annullato" : (d.failure || "motivo non indicato");
      return risposta(422, {
        stato: "fallito", taskId, codice: d.failureCode ?? null,
        messaggio: `Runway non è riuscito a creare l'immagine: ${motivo}. Nessun nuovo tentativo è partito da solo.`,
      });
    }
    if (e instanceof RunwayML.APIError) {
      const s = e.status ?? 0;
      console.error("anteprima-posa: errore Runway", s, e.message);
      if (s === 401) return errore(502, "La chiave di Runway non è valida: controlla RUNWAYML_API_SECRET.");
      if (s === 429) return errore(429, "Troppe richieste a Runway: riprova tra qualche minuto.", { taskId });
      if (s === 404 && taskId) return errore(404, "Lavoro non trovato su Runway: crea una nuova anteprima.");
      if (s >= 400 && s < 500) return errore(400, `Runway ha rifiutato la richiesta: ${e.message}`);
      return errore(502, "Runway non risponde in questo momento: riprova più tardi.", taskId ? { taskId } : {});
    }
    if (req.signal.aborted) return errore(499, "Richiesta interrotta.", taskId ? { taskId } : {});
    console.error("anteprima-posa: errore inatteso", e);
    return errore(500, "Errore inatteso: riprova.", taskId ? { taskId } : {});
  }
}

Deno.serve(gestisci);
