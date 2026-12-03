"use client";
import { useLookupRefresh } from "@/features/useLookupRefresh";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Book, Chapter, getActiveBooks, getCachedActiveBooks, getCachedChapters, getCachedChaptersByBook, getChapters, getChaptersByBook, Question, RevealedAnswer } from "@/lib/api";
import { sortChaptersByPart } from "@/lib/chapterSort";

import { drainQueue, enqueue, queuedIds, queueState, retryFailed, subscribeQueue } from "@/features/practice/answerQueue";
import { startPractice, resumePractice, revealQuestion } from "./api";
const activeKey = "practice-active-session-v1";

export default function PracticePage() {
  return (
    <Suspense fallback={<div className="rounded border border-stone-200 bg-white p-4">Loading practice...</div>}>
      <PracticeContent />
    </Suspense>
  );
}

function PracticeContent() {
  const params = useSearchParams();
  const [books, setBooks] = useState<Book[]>(() => getCachedActiveBooks());
  const [chapters, setChapters] = useState<Chapter[]>(() => {
    const cached = getCachedChapters();
    const initialBookId = params.get("book_id");
    return cached.length || !initialBookId ? cached : getCachedChaptersByBook(Number(initialBookId));
  });
  useLookupRefresh(setBooks, setChapters);
  const [practiceType, setPracticeType] = useState(params.get("practice_type") ?? "mixed");
  const [mode, setMode] = useState(params.get("mode") ?? "random");
  const [bookId, setBookId] = useState(params.get("book_id") ?? "");
  const [chapterIds, setChapterIds] = useState<string[]>(() => params.getAll("chapter_id"));
  const [conditions, setConditions] = useState<string[]>(() => params.getAll("condition"));
  const sourceEntryId = params.get("source_entry_id");
  const requestedSessionId = params.get("session_id");
  const [count, setCount] = useState(sourceEntryId ? "1" : chapterIds.length ? "All" : "10");
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [index, setIndex] = useState(0);
  const [reveal, setReveal] = useState<{ questionId: number; answer: RevealedAnswer } | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestInFlight = useRef(false);
  const sessionInProgress = useRef(false);

  const submitted = useRef(new Set<number>());
  const [pendingCount, setPendingCount] = useState(0);
  const [saveWarning, setSaveWarning] = useState("");
  useEffect(() => {
    getActiveBooks().then(loaded => { setBooks(loaded); if (bookId && !loaded.some(book => String(book.id) === bookId)) { setBookId(""); setChapterIds([]); } }).catch(reason => setError(String(reason)));
    if (bookId) {
      getChaptersByBook(Number(bookId)).then(setChapters).catch(reason => setError(String(reason)));
    } else {
      getChapters().then(setChapters).catch(reason => setError(String(reason)));
    }
  }, []);
  useEffect(() => {
    const refresh = () => { const state = queueState(); setPendingCount(state.count); setSaveWarning(state.warning); };
    const unsubscribe = subscribeQueue(refresh);
    refresh(); void drainQueue();
    let active = true;
    try {
      const saved = JSON.parse(sessionStorage.getItem(activeKey) || "null");
      const linkedSessionId = requestedSessionId === null ? null : Number(requestedSessionId);
      if (linkedSessionId !== null && (!Number.isInteger(linkedSessionId) || linkedSessionId <= 0)) {
        setError("Invalid practice session link.");
      }
      const savedSessionId = saved?.version === 1 && Number.isInteger(saved.sessionId) && saved.sessionId > 0 ? saved.sessionId : null;
      const resumeSessionId = linkedSessionId !== null && Number.isInteger(linkedSessionId) && linkedSessionId > 0 ? linkedSessionId : requestedSessionId === null ? savedSessionId : null;
      if (resumeSessionId) {
        setBusy(true); requestInFlight.current = true;
        resumePractice(resumeSessionId)
          .then(async (session) => {
            if (!active) return;
            sessionStorage.setItem(activeKey, JSON.stringify({version: 1, sessionId: session.session_id}));
            const queued = queuedIds();
            const next = session.questions.findIndex(question => !question.answered && !queued.has(question.question_id));
            const position = next < 0 ? session.questions.length : next;
            setSessionId(session.session_id); setQuestions(session.questions); setIndex(position);
            sessionInProgress.current = next >= 0;
            const question = session.questions[position];
            if (question?.revealed) {
              const answer = await revealQuestion(session.session_id, question.question_id);
              if (active) setReveal({questionId: question.question_id, answer});
            }
          }).catch(reason => { if (active) setError(`Session recovery failed: ${String(reason)}`); })
          .finally(() => { if (active) { setBusy(false); requestInFlight.current = false; } });
      }
    } catch { setError("Stored session was invalid. Start a new session."); }
    const online = () => { void drainQueue(); };
    window.addEventListener("online", online);
    return () => { active = false; unsubscribe(); window.removeEventListener("online", online); };
  }, [requestedSessionId]);
  const currentQuestion = questions[index];
  const shown = reveal?.questionId === currentQuestion?.question_id;
  const sessionActive = sessionId !== null && Boolean(currentQuestion);
  function changeMode(nextMode: string) {
    setMode(nextMode);
    if (nextMode !== "random") setConditions([]);
  }
  function toggleCondition(value: string) {
    setMode("random");
    setConditions(current => current.includes(value)
      ? current.filter(item => item !== value)
      : [...current, value]);
  }
  async function start() {
    if (requestInFlight.current || sessionInProgress.current || sessionActive || queueState().count) return;
    requestInFlight.current = true; setBusy(true); setError("");
    try {
      const res = await startPractice({ practice_type: practiceType, mode, book_ids: bookId ? [Number(bookId)] : [], chapter_ids: chapterIds.map(Number), source_entry_ids: sourceEntryId ? [Number(sourceEntryId)] : [], question_count: count === "All" ? null : Number(count), conditions });
      sessionStorage.setItem(activeKey, JSON.stringify({version: 1, sessionId: res.session_id, questions: res.questions, position: 0}));
      sessionInProgress.current = res.questions.length > 0;
      submitted.current.clear();
      setSessionId(res.session_id); setQuestions(res.questions); setIndex(0); setReveal(null); setNoteOpen(false); setNote("");
    } catch (reason) { setError(String(reason)); }
    finally { requestInFlight.current = false; setBusy(false); }
  }
  async function showAnswer() {
    if (!currentQuestion || !sessionId || requestInFlight.current || shown) return;
    requestInFlight.current = true; setBusy(true); setError("");
    try {
      const answer = await revealQuestion(sessionId, currentQuestion.question_id);
      setReveal({ questionId: currentQuestion.question_id, answer });
    } catch (reason) { setError(String(reason)); }
    finally { requestInFlight.current = false; setBusy(false); }
  }
  function answer(result: "correct" | "wrong") {
    if (!currentQuestion || !sessionId || !shown || submitted.current.has(currentQuestion.question_id)) return;
    submitted.current.add(currentQuestion.question_id);
    enqueue({ session_id: sessionId, question_id: currentQuestion.question_id, result, note: note.trim() || undefined });
    const nextIndex = index + 1;
    sessionStorage.setItem(activeKey, JSON.stringify({version: 1, sessionId, questions, position: nextIndex}));
    if (nextIndex >= questions.length) sessionInProgress.current = false;
    setIndex(nextIndex); setReveal(null); setNoteOpen(false); setNote("");
    void drainQueue();
  }
  return (
    <div className="space-y-4">
      <section className="grid gap-2 rounded border border-stone-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-5">
        <label className="grid gap-1 text-xs font-medium text-stone-600"><span>Practice content</span><Select value={practiceType} onChange={setPracticeType} options={["vocabulary", "vocab_word_to_meaning", "vocab_meaning_to_word", "kanji", "mixed", "kanji_example_words"]} disabled={sessionActive || busy} /></label>
        <label className="grid gap-1 text-xs font-medium text-stone-600"><span>Quick preset</span><Select value={mode} onChange={changeMode} options={["random", "wrong", "weak", "never_practiced", "mastery_review", "starred", "starred_priority"]} disabled={sessionActive || busy} /></label>
        <label className="grid gap-1 text-xs font-medium text-stone-600"><span>Book</span><select aria-label="Book" disabled={sessionActive || busy} className="min-h-11 rounded border border-stone-300 px-3 text-base font-normal text-ink" value={bookId} onChange={(event) => { const nextBookId = event.target.value; setBookId(nextBookId); setChapterIds([]); (nextBookId ? getChaptersByBook(Number(nextBookId)) : getChapters()).then(loaded => setChapters(current => mergeChapters(current, loaded))).catch(reason => setError(String(reason))); }}><option value="">All books</option>{books.map(book => <option key={book.id} value={book.id}>{book.title}</option>)}</select></label>
        <label className="grid gap-1 text-xs font-medium text-stone-600"><span>Questions</span><select aria-label="Question count" disabled={sessionActive || busy} className="min-h-11 rounded border border-stone-300 px-3 text-base font-normal text-ink" value={count} onChange={(e) => setCount(e.target.value)}>{["1", "10", "20", "30", "50", "All"].map((v) => <option key={v} value={v}>{v === "All" ? "All (up to 2,000)" : v}</option>)}</select></label>
        <p className="self-end pb-2 text-xs leading-5 text-stone-500 sm:col-span-2 lg:col-span-1"><strong className="text-stone-700">Preset</strong> is one quick filter. Choosing a detailed filter resets it to Random.</p>
        <ChapterPicker books={books} chapters={chapters.filter(chapter => !bookId || String(chapter.book_id) === bookId)} selected={chapterIds} setSelected={setChapterIds} disabled={sessionActive || busy} />
        <fieldset disabled={sessionActive || busy} className="rounded border border-stone-200 p-3 sm:col-span-2 lg:col-span-5"><legend className="px-1 text-sm font-semibold">Detailed filters</legend><div className="grid gap-3 md:grid-cols-[1fr_2fr_1fr]"><ConditionGroup title="Knowledge" description="Your manual mark" options={[["known", "✓ Know"], ["unknown", "✕ Don’t know"]]} conditions={conditions} toggle={toggleCondition} /><ConditionGroup title="Progress" description="Current practice status" options={[["never_practiced", "New"], ["learning", "Learning"], ["weak", "Weak"], ["mastered", "Mastered"], ["wrong", "Last answer wrong"]]} conditions={conditions} toggle={toggleCondition} /><ConditionGroup title="Importance" description="Your saved items" options={[["starred", "Starred"]]} conditions={conditions} toggle={toggleCondition} /></div><p className="mt-3 text-xs text-stone-500"><strong>Inside one category:</strong> match any selected. <strong>Between categories:</strong> match all categories.</p></fieldset>
        <button disabled={sessionActive || busy} className="min-h-12 rounded bg-ink px-4 font-semibold text-white disabled:opacity-50 sm:col-span-2 lg:col-span-5" onClick={start}>{sessionActive ? "Session in progress" : busy ? "Please wait..." : sessionId ? "New session" : "Start"}</button>
      </section>
      {error && <p role="alert" className="text-persimmon">{error}</p>}
      {saveWarning && <div role="alert" className="flex items-center gap-3 text-sm text-persimmon"><span>{saveWarning}</span><button className="underline" onClick={() => void retryFailed()}>Retry</button></div>}
      {currentQuestion ? (
        <section className="flex min-h-[420px] flex-col items-center justify-center rounded border border-stone-200 bg-white p-6 text-center">
          <div className="mb-4 text-sm text-stone-500">{index + 1} / {questions.length}{currentQuestion.question_type === "important_kanji_word" ? "" : ` · ${currentQuestion.question_type.replaceAll("_", " ")}`}</div>
          <QuestionPrompt key={currentQuestion.question_id} question={currentQuestion} />
          {shown ? <RevealDetails answer={reveal.answer} hideSecondary={isKanjiVocabularyMeaningQuestion(currentQuestion)} /> : <button disabled={busy} className="mb-8 min-h-14 rounded bg-moss px-8 font-semibold text-white disabled:opacity-50" onClick={showAnswer}>Show answer</button>}
          {shown && <div className="w-full max-w-md space-y-3">
            {noteOpen ? <label className="block text-left text-sm font-medium">Note (optional)<textarea autoFocus className="mt-1 w-full rounded border border-stone-300 p-3" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></label> : <button type="button" className="min-h-11 text-sm font-medium text-ink underline underline-offset-4" onClick={() => setNoteOpen(true)}>Add note</button>}
            <div className="grid grid-cols-2 gap-3"><button className="min-h-14 rounded border border-persimmon font-semibold text-persimmon" onClick={() => answer("wrong")}>Wrong</button><button className="min-h-14 rounded bg-moss font-semibold text-white" onClick={() => answer("correct")}>Correct</button></div>
          </div>}
        </section>
      ) : questions.length ? <p className="rounded border border-stone-200 bg-white p-4">{pendingCount ? `Saving ${pendingCount} answer${pendingCount === 1 ? "" : "s"}...` : "Session complete."}</p> : null}
    </div>
  );
}

function QuestionPrompt({ question }: { question: Question }) {
  if (isKanjiVocabularyMeaningQuestion(question)) {
    return <KanjiVocabularyPrompt prompt={question.prompt} />;
  }
  if (!question.question_type.startsWith("example_kanji_")) {
    return <div className="mb-8 break-words text-5xl font-semibold sm:text-7xl">{question.prompt}</div>;
  }
  const [word, target, context, instruction] = question.prompt.split("\n");
  return <div className="mb-8 w-full max-w-lg space-y-3 break-words">
    <div className="text-4xl font-semibold sm:text-5xl">{word}</div>
    <div className="text-base text-stone-600">{target}<br />{context}</div>
    <div className="pt-2 text-xl font-medium">{instruction}</div>
  </div>;
}

function KanjiVocabularyPrompt({ prompt }: { prompt: string }) {
  const [showReading, setShowReading] = useState(false);
  const [expression, reading] = prompt.split("\n", 2);
  return <div className="mb-8">
    <div lang="ja" className="break-words text-5xl font-semibold sm:text-7xl">{expression}</div>
    {showReading && <div lang="ja" className="mt-3 text-xl text-stone-600 sm:text-2xl">{reading}</div>}
    <button type="button" className="mt-4 min-h-11 text-sm font-medium text-moss underline underline-offset-4" onClick={() => setShowReading(current => !current)}>{showReading ? "Hide reading" : "Show reading"}</button>
  </div>;
}

function isKanjiVocabularyMeaningQuestion(question: Question) {
  const [expression, reading] = question.prompt.split("\n", 2);
  return question.item_type === "vocabulary" && question.question_type === "japanese_to_meaning" && /[\u3400-\u9fff]/.test(expression) && Boolean(reading);
}

function RevealDetails({ answer, hideSecondary = false }: { answer: RevealedAnswer; hideSecondary?: boolean }) {
  const context = answer.context;
  if (!context) return <div className="mb-8 space-y-2"><div className="text-3xl font-semibold text-moss">{answer.answer_primary}</div>{!hideSecondary && answer.answer_secondary && <div className="text-xl text-stone-600">{answer.answer_secondary}</div>}</div>;
  return <div className="mb-8 w-full max-w-xl space-y-4 text-left">
    {context.kind === "important_kanji_word" ? <div className="text-center"><div className="text-4xl font-semibold">{context.word}</div><p className="mt-3 text-2xl text-moss">{context.reading}</p><p className="mt-3 text-xl">{context.meaning}</p></div> : context.kind === "kanji" ? <><div className="text-center text-6xl font-semibold">{context.kanji}</div><p><strong>Meaning</strong> {context.meanings?.join(" / ") || "—"}</p><p><strong>Onyomi</strong> {context.onyomi?.join(" / ") || "—"}</p><p><strong>Kunyomi</strong> {context.kunyomi?.join(" / ") || "—"}</p>{Boolean(context.examples?.length) && <div><h3 className="mb-2 font-semibold">Examples</h3><div className="space-y-2">{context.examples?.map((example, i) => <div key={i} className="rounded border border-stone-200 p-3"><strong>{example.word}</strong> · {example.reading} · {example.meaning}</div>)}</div></div>}</> : <><div className="text-4xl font-semibold">{context.kanji}</div><p><strong>Target meaning</strong> {context.target_meaning}</p>{context.target_reading && <p><strong>Target reading</strong> {context.target_reading}</p>}<p><strong>Onyomi</strong> {context.onyomi?.join(" / ") || "—"}</p><p><strong>Kunyomi</strong> {context.kunyomi?.join(" / ") || "—"}</p><div className="border-t border-stone-200 pt-3"><p><strong>Word</strong> {context.word}</p><p><strong>Reading</strong> {context.reading}</p><p><strong>Meaning</strong> {context.meaning}</p></div></>}
  </div>;
}

function Select({ value, onChange, options, disabled }: { value: string; onChange: (value: string) => void; options: string[]; disabled?: boolean }) {
  const labels: Record<string, string> = {
    vocab_word_to_meaning: "Vocab word → meaning",
    vocab_meaning_to_word: "Vocab meaning → word",
    random: "Random (no quick filter)",
    wrong: "Last answer wrong",
    weak: "Weak",
    never_practiced: "New",
    mastery_review: "Not mastered",
    starred: "Starred only",
    starred_priority: "Starred — weakest first",
  };
  return <select disabled={disabled} className="min-h-11 rounded border border-stone-300 px-3 text-base font-normal text-ink" value={value} onChange={(e) => onChange(e.target.value)}>{options.map((o) => <option key={o} value={o}>{labels[o] ?? o.replaceAll("_", " ")}</option>)}</select>;
}

function ConditionGroup({title, description, options, conditions, toggle}: {title: string; description: string; options: string[][]; conditions: string[]; toggle: (value: string) => void}) {
  return <div className="rounded border border-stone-200 bg-stone-50 p-3"><div className="font-semibold">{title}</div><p className="mb-2 text-xs text-stone-500">{description}</p><div className="flex flex-wrap gap-2">{options.map(([value, label]) => <label key={value} className={`cursor-pointer rounded border px-3 py-2 text-sm ${conditions.includes(value) ? "border-ink bg-ink text-white" : "border-stone-300 bg-white"}`}><input type="checkbox" className="sr-only" checked={conditions.includes(value)} onChange={() => toggle(value)} />{label}</label>)}</div></div>;
}

function ChapterPicker({books, chapters, selected, setSelected, disabled}: {books: Book[]; chapters: Chapter[]; selected: string[]; setSelected: (value: string[] | ((current: string[]) => string[])) => void; disabled: boolean}) {
  const [search, setSearch] = useState("");
  const orderedChapters = sortChaptersByPart(chapters);
  const visible = orderedChapters.filter(chapter => {
    const book = books.find(entry => entry.id === chapter.book_id);
    return `${book?.title ?? ""} ${chapter.chapter_number} ${chapter.title}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
  });
  const selectedNames = orderedChapters.filter(chapter => selected.includes(String(chapter.id)));
  return <details className="group sm:col-span-2 lg:col-span-5">
    <summary className={`flex min-h-12 list-none items-center justify-between rounded border border-stone-300 bg-white px-4 font-medium marker:content-none ${disabled ? "pointer-events-none opacity-50" : "cursor-pointer hover:border-moss"}`}>
      <span>{selected.length ? `${selected.length} chapter${selected.length === 1 ? "" : "s"} selected` : "All chapters"}</span>
      <span className="text-sm font-normal text-stone-500">Choose chapters <span className="ml-1 inline-block transition group-open:rotate-180">⌄</span></span>
    </summary>
    <div className="mt-2 rounded border border-stone-300 bg-white p-3">
      <div className="flex flex-wrap gap-2"><input aria-label="Search chapters" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search chapters…" className="min-h-11 min-w-56 flex-1 rounded border border-stone-300 px-3" /><button type="button" className="min-h-11 rounded border border-stone-300 px-3 text-sm font-medium" onClick={() => setSelected(orderedChapters.map(chapter => String(chapter.id)))}>Select all</button><button type="button" className="min-h-11 rounded border border-stone-300 px-3 text-sm font-medium" onClick={() => setSelected([])}>Clear</button></div>
      {selectedNames.length > 0 && <p className="mt-3 truncate text-sm text-stone-500">Selected: {selectedNames.map(chapter => `L${chapter.chapter_number}`).join(", ")}</p>}
      <div className="mt-3 max-h-72 overflow-y-auto border-t border-stone-200 pt-2">{visible.map(chapter => { const id = String(chapter.id); const book = books.find(entry => entry.id === chapter.book_id); return <label key={chapter.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded px-2 hover:bg-stone-50"><input type="checkbox" checked={selected.includes(id)} onChange={() => setSelected(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id])} className="h-4 w-4 accent-moss" /><span className="min-w-0"><span className="font-medium">Lesson {chapter.chapter_number}</span><span className="ml-2 text-stone-600">{chapter.title}</span>{!book || books.length < 2 ? null : <span className="ml-2 text-xs text-stone-400">{book.title}</span>}</span></label>; })}{visible.length === 0 && <p className="p-4 text-center text-sm text-stone-500">No chapters found.</p>}</div>
    </div>
  </details>;
}

function mergeChapters(current: Chapter[], loaded: Chapter[]) {
  const byId = new Map(current.map((chapter) => [chapter.id, chapter]));
  for (const chapter of loaded) byId.set(chapter.id, chapter);
  return sortChaptersByPart(Array.from(byId.values()));
}
