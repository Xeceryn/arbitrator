import { bybitAdapter } from "../adapters/bybit";
import { runBookStream } from "../book-stream";

await runBookStream(bybitAdapter);
