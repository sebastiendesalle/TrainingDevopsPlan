import express, { Express, Request, Response } from "express";
import cors from "cors";
import { Pool } from "pg";
import * as planData from "./plan.json";

//database connection
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

//create express app
const app: Express = express();
const port = 3000;

app.use(cors());
app.use(express.json());

//setup routes
app.get("/api", (req: Request, res: Response) => {
  res.json({ message: "Express + ts jabro" });
});

//activity route
app.get("/api/activities", async (req: Request, res: Response) => {
  try {
    const result = await pool.query(
      "SELECT * FROM activities ORDER BY start_time DESC"
    );
    res.json(result.rows);
  } catch (err) {
    console.error("API: Error querying activities", err);
    res.status(500).json({ error: "internal server error" });
  }
});

// laps per run: all of them (compact), or one activity's with ?activity_id=
app.get("/api/laps", async (req: Request, res: Response) => {
  const id = req.query.activity_id;
  if (id !== undefined && !/^\d+$/.test(String(id))) {
    res.status(400).json({ error: "activity_id must be a number" });
    return;
  }
  try {
    const result = id
      ? await pool.query(
          "SELECT * FROM activity_laps WHERE activity_id = $1 ORDER BY lap_index",
          [String(id)]
        )
      : await pool.query(
          "SELECT activity_id, lap_index, distance_m, duration_sec, avg_speed, avg_hr FROM activity_laps ORDER BY activity_id, lap_index"
        );
    res.json(result.rows);
  } catch (err: any) {
    // The worker creates the table on its first run after a deploy.
    if (err?.code === "42P01") {
      res.json([]);
      return;
    }
    console.error("API: Error querying laps", err);
    res.status(500).json({ error: "internal server error" });
  }
});

// The worker creates these tables on its first run after a deploy; until
// then an empty answer is the right one.
const MISSING_TABLE = "42P01";

// one run's pace and heart rate over time: { t, d, v, hr } arrays
app.get("/api/streams", async (req: Request, res: Response) => {
  const id = String(req.query.activity_id ?? "");
  if (!/^\d+$/.test(id)) {
    res.status(400).json({ error: "activity_id must be a number" });
    return;
  }
  try {
    const result = await pool.query("SELECT points FROM activity_streams WHERE activity_id = $1", [id]);
    res.json(result.rows[0]?.points ?? null);
  } catch (err: any) {
    if (err?.code === MISSING_TABLE) {
      res.json(null);
      return;
    }
    console.error("API: Error querying streams", err);
    res.status(500).json({ error: "internal server error" });
  }
});

// every run's best efforts (fastest 1 km, 5 km, ...), with the run's date
app.get("/api/best-efforts", async (req: Request, res: Response) => {
  try {
    const result = await pool.query(
      `SELECT e.activity_id, e.distance_m, e.seconds, a.start_time
         FROM activity_best_efforts e JOIN activities a ON a.id = e.activity_id
        ORDER BY e.distance_m, e.seconds`
    );
    res.json(result.rows);
  } catch (err: any) {
    if (err?.code === MISSING_TABLE) {
      res.json([]);
      return;
    }
    console.error("API: Error querying best efforts", err);
    res.status(500).json({ error: "internal server error" });
  }
});

// when the Garmin sync last worked, and its last error
app.get("/api/status", async (req: Request, res: Response) => {
  try {
    const result = await pool.query(
      "SELECT last_ok, last_full, last_error, last_error_at FROM sync_status WHERE id = 1"
    );
    res.json(result.rows[0] ?? null);
  } catch (err: any) {
    if (err?.code === MISSING_TABLE) {
      res.json(null);
      return;
    }
    console.error("API: Error querying sync status", err);
    res.status(500).json({ error: "internal server error" });
  }
});

// get plan
app.get("/api/plan", (req: Request, res: Response) => {
  try {
    res.json(planData.MainPlan);
  } catch (err) {
    console.error("API: Error reading plan.json", err);
    res.status(500).json({ error: "internal server error" });
  }
});
// start server
app.listen(port, () => {
  console.log(`[server]: API server is running at http://localhost:${port}`);
});
