import {readdir,readFile} from 'node:fs/promises'
export async function schemaSql(){
  const directory=new URL('../migrations/',import.meta.url)
  const files=(await readdir(directory)).filter(name=>/^\d+\.sql$/.test(name)).sort()
  return (await Promise.all(files.map(name=>readFile(new URL(name,directory),'utf8')))).join('\n')
}
export const executableSchema=sql=>sql.replace(/^\s*--[^\n]*/gm,'').replace(/CREATE TABLE[\s\S]*?;/g,block=>block.replace(/\n/g,' ')).replace(/CREATE TRIGGER[\s\S]*?^END;/gm,block=>block.replace(/\n/g,' '))
