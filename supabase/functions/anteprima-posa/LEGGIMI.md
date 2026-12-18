# Anteprima installazione (Runway)

Nella scheda di una pratica, sotto **Materiale & note**, il pulsante
**✨ Anteprima installazione** prende due foto, quella del punto di posa e quella del
prodotto, e chiede a Runway un'immagine realistica del prodotto già installato. Il
risultato si salva tra gli allegati della pratica, come le altre foto.

L'app (index.html) non parla direttamente con Runway: passa da questa funzione di
Supabase, che è l'unico posto dove sta la chiave di Runway. La chiave non va mai
scritta in index.html, perché lì chiunque apra la pagina potrebbe leggerla.

## Da fare una volta sola

### 1. Chiave di Runway

1. Entra su <https://dev.runway.com> e apri il progetto.
2. In **API Keys** crea una chiave e copiala. Runway la mostra una volta sola.
3. Non incollarla in chat, in email o nel codice: serve solo al punto 2.

### 2. Chiave nei segreti di Supabase

Su <https://supabase.com>, nel progetto dell'app: **Edge Functions → Secrets**, aggiungi

| Nome | Valore |
| --- | --- |
| `RUNWAYML_API_SECRET` | la chiave copiata da Runway |

### 3. Pubblicare la funzione

**Dal sito di Supabase**: **Edge Functions → Deploy a new function → Via Editor**.
Come nome scrivi esattamente `anteprima-posa`, incolla tutto il contenuto di
`supabase/functions/anteprima-posa/index.ts` e premi **Deploy**. Lascia attivo il
controllo del JWT («Verify JWT»).

**Oppure da terminale**, con la [CLI di Supabase](https://supabase.com/docs/guides/cli),
dalla cartella del progetto:

```bash
supabase functions deploy anteprima-posa --project-ref yphcoqpivbmwtciqwrcu
```

Se la funzione cambia, va ripubblicata allo stesso modo.

## Chi la può usare

Solo chi entra nell'app come **amministratore**. La funzione lo verifica da sola con
`mio_ruolo()` di `supabase/setup.sql`, quindi chi è in sola lettura non spende crediti.

## Costi e dati

- Ogni anteprima consuma crediti del progetto Runway. Parte solo quando si preme
  **Crea anteprima** o **Crea un'altra versione**. Se Runway fallisce, non viene
  ritentata in automatico. I crediti rimasti si vedono su <https://dev.runway.com>.
- Le due foto vengono ridotte (lato lungo massimo 1600 px) e inviate a Runway solo
  per creare l'immagine.
- I link delle immagini di Runway scadono in 24-48 ore. Per questo la funzione scarica
  subito l'immagine e la passa all'app, che la salva nel dispositivo. Finisce poi nel
  «Backup completo (ZIP)» come gli altri allegati.
- L'immagine è indicativa e creata con l'intelligenza artificiale: misure e dettagli
  possono essere diversi dall'installazione reale.

## Se qualcosa non va

| Messaggio nell'app | Cosa fare |
| --- | --- |
| «La funzione "anteprima-posa" non è ancora pubblicata…» | Fai il punto 3. |
| «Manca la chiave di Runway…» | Fai il punto 2, poi riprova. |
| «La chiave di Runway non è valida…» | Crea una nuova chiave (punto 1) e sostituiscila nei segreti. |
| «Runway ha rifiutato la richiesta: …» | Spesso sono crediti finiti: ricaricali su dev.runway.com. |
| «Runway sta ancora lavorando…» | Premi **Controlla di nuovo** tra poco: riprende lo stesso lavoro senza pagarlo due volte. |
| «Runway non è riuscito a creare l'immagine: …» | Di solito è il filtro dei contenuti: prova con altre foto. |
| «Solo l'amministratore può creare anteprime.» | Entra con l'utente amministratore. |
| «Il server ha risposto con un errore (401)…» anche dopo essere rientrati | Nelle impostazioni della funzione su Supabase disattiva «Verify JWT». La funzione controlla comunque da sola chi la usa. |

## Per chi modifica il codice

- Modello: `nano_banana_2.1` su `POST /v1/text_to_image`, con l'SDK ufficiale
  `@runwayml/sdk` (versione indicata in cima a `index.ts`).
- Il formato dell'immagine si sceglie fra quelli da 1K più vicini alle proporzioni della
  foto del cantiere, per non ritagliarla. Se si cambia modello, `MODELLO` e `FORMATI`
  vanno aggiornati insieme. Ogni modello ha i suoi formati: vedi
  <https://docs.dev.runwayml.com/api.md>.
- La funzione aspetta Runway al massimo 110 secondi, sotto il limite di circa 150 secondi
  di una Edge Function. Se non basta risponde `in_corso` con il `taskId`, e l'app richiama
  con lo stesso `taskId`.
