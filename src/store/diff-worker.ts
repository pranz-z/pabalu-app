// Compares two scans off the main thread. Not for speed: run inline, this code takes some of Pabalu's own
// callback searches past the safety sweep's 30,000-node ceiling (main already reaches about 26,900), and a cut
// search reports a possible Prisma effect. The sweep does not follow a worker's URL.
import { parentPort, workerData } from 'node:worker_threads'
import { compareScan } from './digest-record.js'

parentPort!.postMessage(compareScan(workerData))
