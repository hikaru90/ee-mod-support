import { InMemorySupportStore } from './memory-store'
import { describeSupportStore } from './store-contract'

describeSupportStore('in memory', async () => new InMemorySupportStore())
