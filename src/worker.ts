import { migrate } from "./db";
import { startWorkers } from "./dispatch";
migrate()
  .then(() => startWorkers())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
