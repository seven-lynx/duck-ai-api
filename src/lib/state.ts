import { BROWSER_BASE_HEADERS, randomDcm } from "./headers"

interface State {
  dcs: "1"
  dcm: string
  headers: Record<string, string>
}

export const state: State = {
  dcs: "1",
  dcm: randomDcm(),
  headers: { ...BROWSER_BASE_HEADERS },
}
