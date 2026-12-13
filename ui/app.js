window.orqella.ready(async (ctx) => {
  const m = await window.orqella.call("system.metrics");
  document.getElementById("out").textContent = `${ctx.node.name}: CPU ${Math.round(m.cpu_percent)}% · memory ${Math.round((m.memory_used / m.memory_total) * 100)}%`;
});