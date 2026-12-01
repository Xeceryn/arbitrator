import { bitgetAdapter } from "../adapters/bitget";
import { runBookStream } from "../book-stream";

await runBookStream(bitgetAdapter);
