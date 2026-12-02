const express = require("express");
const app = express();
app.use("/api/admin/system", (req, res) => res.json({ reached: true, path: req.path }));
app.use((req, res) => res.status(404).send("no"));
const s = app.listen(0, "127.0.0.1", async () => {
  const b = `http://127.0.0.1:${s.address().port}`;
  for (const p of ["/api/admin/system/", "/API/admin/system/", "/Api/Admin/System/"]) {
    const r = await fetch(b + p);
    console.log(p.padEnd(24), r.status, (await r.text()).slice(0, 40));
  }
  s.close();
});
