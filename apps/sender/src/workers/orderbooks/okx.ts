import { okxAdapter } from "../adapters/okx";
import { runBookStream } from "../book-stream";

await runBookStream(okxAdapter);
