"""Temporary: time the option prices tool on the real lake, and look at the file layout. Prints no keys."""
import io, os, sys, time, tempfile, pathlib
sys.path.insert(0, "services/engine")
import pyarrow.parquet as pq
from engine import qa_agent
from engine.lake import Lake
lake = Lake.from_env()
under = "options/market=nse/underlying=NIFTY/"
lst = [(k, n) for k, n in lake.store.list(under) if k.endswith("data.parquet")]
sel = [x for x in lst if "expiry=2020" <= x[0].split("/")[-2] <= "expiry=2024-12-31"]
print("FILES", len(lst), "in range", len(sel), "MB", round(sum(n for _, n in sel) / 1e6))
k = sel[len(sel) // 2][0]
t = time.time(); raw = lake.store.get(k); print("ONE GET s", round(time.time() - t, 2), len(raw))
md = pq.ParquetFile(io.BytesIO(raw)).metadata
print("ROWGROUPS", md.num_row_groups, "rows", md.num_rows, "cols", [md.schema.column(i).name for i in range(md.num_columns)])
for col in range(md.num_columns):
    print(" col", md.schema.column(col).name, sum(md.row_group(r).column(col).total_compressed_size for r in range(md.num_row_groups)))
ws = qa_agent.Workspace(pathlib.Path(tempfile.mkdtemp()), lake=lake)
t = time.time()
out = qa_agent.tool_load_option_prices(ws, "p", "NIFTY", "2020-01-01", "2024-12-31", ["12:30", "13:30"])
print("TOOL s", round(time.time() - t, 1)); print(out[:1500])
