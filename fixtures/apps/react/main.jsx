import { StrictMode, Suspense, lazy, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

const TaskDetail = lazy(() => import("./detail.jsx"));

function useRoute() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = (to) => {
    window.history.pushState({}, "", to);
    setPath(to);
  };
  return [path, go];
}

function TaskList({ go }) {
  const [tasks, setTasks] = useState(null);
  const [filter, setFilter] = useState("");
  const [status, setStatus] = useState("all");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetch("/api/tasks").then((r) => r.json()).then((j) => setTasks(j.tasks));
  }, []);

  const shown = useMemo(
    () => (tasks || []).filter((t) => t.title.toLowerCase().includes(filter.toLowerCase()) && (status === "all" || t.status === status)),
    [tasks, filter, status],
  );

  const add = async (e) => {
    e.preventDefault();
    const r = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) });
    const j = await r.json();
    if (!r.ok) {
      setMessage(j.error);
      return;
    }
    setTasks((ts) => [...ts, j.task]);
    setTitle("");
    setMessage("Task added");
  };
  const archive = async () => {
    const r = await fetch("/api/tasks/archive", { method: "POST" });
    if (!r.ok) return; // swallowed on purpose: a silent failure
    setTasks([]);
  };

  if (tasks === null) return <p>Loading tasks…</p>;
  return (
    <section>
      <h1>Team tasks</h1>
      <p id="count">{shown.length} of {tasks.length} tasks</p>
      <div className="toolbar">
        <label htmlFor="filter">Filter tasks</label>{" "}
        <input id="filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Type to filter" />{" "}
        <label htmlFor="status">Status</label>{" "}
        <select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All</option>
          <option value="open">Open</option>
          <option value="done">Done</option>
          <option value="blocked">Blocked</option>
        </select>{" "}
        <button className="btn" onClick={archive}>Archive all</button>{" "}
        <button className="btn">Export CSV</button>
      </div>
      <ul id="tasks">
        {shown.map((t) => (
          <li key={t.id} className="task">
            <a href={`/react/task/${t.id}`} onClick={(e) => { e.preventDefault(); go(`/react/task/${t.id}`); }}>{t.title}</a>{" "}
            <span className="muted">— {t.owner}, {t.status}</span>
          </li>
        ))}
      </ul>
      <form onSubmit={add} aria-label="Add task">
        <label htmlFor="new">New task</label>{" "}
        <input id="new" value={title} onChange={(e) => setTitle(e.target.value)} />{" "}
        <button className="btn" type="submit">Add</button>
      </form>
      {message && <p role="status" className={message === "Task added" ? "ok" : "error"}>{message}</p>}
    </section>
  );
}

function App() {
  const [path, go] = useRoute();
  const m = /^\/react\/task\/(\d+)$/.exec(path);
  if (m) {
    return (
      <Suspense fallback={<p>Loading task…</p>}>
        <TaskDetail id={Number(m[1])} go={go} />
      </Suspense>
    );
  }
  return <TaskList go={go} />;
}

createRoot(document.getElementById("root")).render(<StrictMode><App /></StrictMode>);
