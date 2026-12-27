import { useEffect, useState } from "react";

export default function TaskDetail({ id, go }) {
  const [task, setTask] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch(`/api/tasks/${id}`).then(async (r) => {
      const j = await r.json();
      if (r.ok) setTask(j.task);
      else setError("Task not found");
    });
  }, [id]);
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!task) return <p>Loading task…</p>;
  return (
    <article>
      <h1>{task.title}</h1>
      <dl>
        <dt>Owner</dt><dd id="owner">{task.owner}</dd>
        <dt>Status</dt><dd>{task.status}</dd>
        <dt>Due date</dt><dd>{task.due}</dd>
        <dt>Estimate</dt><dd>{task.estimate}</dd>
      </dl>
      <p>{task.notes}</p>
      <a href="/react/" onClick={(e) => { e.preventDefault(); go("/react/"); }}>Back to all tasks</a>
    </article>
  );
}
