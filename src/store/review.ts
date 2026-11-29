import { dirname,join,resolve } from 'node:path'
import { canonical,hash,jsonFiles,readJson,writeJson } from './files.js'

/** Independent, atomic records let different windows accept different findings concurrently. */
export function reviewStore(preferencesFile: string, project: string) {
  if (!/^[a-f0-9]{64}$/.test(project)) throw new Error('Invalid project identifier.')
  const directory=async()=>join(await canonical(dirname(resolve(preferencesFile))),'review',project)
  return {
    accept: async (id:string,note:string)=>writeJson(join(await directory(),hash(id)+'.json'),{id,note}),
    async accepted(ids:string[]): Promise<Record<string,string>> {
      const dir=await directory()
      const visible=new Set(ids), result:Record<string,string>=Object.create(null)
      for(const name of await jsonFiles(dir)) {
        const record=(await readJson(join(dir,name)))?.value as {id?:string;note?:string}|undefined
        if(record?.id && visible.has(record.id) && typeof record.note==='string' && name===hash(record.id)+'.json') result[record.id]=record.note
      }
      return result
    },
  }
}
