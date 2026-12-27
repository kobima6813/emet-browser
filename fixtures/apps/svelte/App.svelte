<script>
  import { fade } from "svelte/transition";
  let count = $state(0);
  let open = $state(false);
  let draft = $state("");
  let todos = $state(["Check the lamp oil", "Log the tide tables", "Radio the harbor master"]);
  function add(e) {
    e.preventDefault();
    if (!draft.trim()) return;
    todos.push(draft.trim());
    draft = "";
  }
</script>

<article>
  <h1>Notes from the lighthouse</h1>
  <p>The lighthouse at Cape Varen was built in 1887 after three winters of wrecks on the northern shoal. Its lamp burned whale oil first, then kerosene, and from 1934 a single electric bulb magnified by a lens taller than a person.</p>
  <p>Keepers worked in pairs through the dark months. They trimmed the wick, wound the clockwork that turned the lens, and wrote every passing ship into a ledger that still sits in the watch room. On clear nights the beam reached twenty-two nautical miles.</p>
  <p>Automation arrived in 1979. The clockwork was replaced by a motor the size of a loaf of bread, and the ledger gained its final entry. Visitors can still climb the 142 steps on summer weekends, and the fog signal is tested at noon on the first Monday of each month.</p>
  <p>People who grew up nearby say the light was how they found their way home. The harbor has satellite navigation now, but nobody has forgotten the last lighthouse keeper.</p>
</article>

<section>
  <h2>Visitor counter</h2>
  <p id="count">Visitors today: {count}</p>
  <button class="btn" onclick={() => count += 1}>Count a visitor</button>
</section>

<section>
  <button class="btn" onclick={() => (open = !open)} aria-expanded={open}>{open ? "Hide" : "Show"} opening hours</button>
  {#if open}
    <div id="hours" transition:fade={{ duration: 200 }}>
      <p>Open Saturday and Sunday, 10:00 to 16:00, June through September.</p>
    </div>
  {/if}
</section>

<section>
  <h2>Keeper's list</h2>
  <ul id="todos">
    {#each todos as t}
      <li class="todo">{t}</li>
    {/each}
  </ul>
  <form onsubmit={add}>
    <label for="todo">New item</label>
    <input id="todo" bind:value={draft} />
    <button class="btn" type="submit">Add item</button>
  </form>
  <p id="total">{todos.length} items on the list</p>
</section>
