// Compares two scans off the main thread, like the scan itself.
import { parentPort, workerData } from 'node:worker_threads'
import { compareScan } from './digest-record.js'

parentPort!.postMessage(compareScan(workerData))
