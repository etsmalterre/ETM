// The écru coloris a DYED fini is made from (LIVA #1469, client order 3969).
//
// The dyer needs the undyed base, normally the écru's coloris named « ecru ». Some écrus name it
// otherwise: « ecru/ecru » (329), « natural » (017), « crudonata » (207). With no « ecru » the client
// line took every coloris of the écru: its recipe then asked for the grey yarns too, « Tricoter chez »
// stayed greyed with the right yarn reserved, and grey pieces were offered for dyeing. The fini's
// fiche names its écru coloris (ref_fini.IDcolori_ecru): it decides there.
//
// The name still wins when it exists: on some references the fiche says another coloris
// (« 282B2 » : gris8985), and which one is right is not settled.

/** Pure: the base coloris ids, [] when neither the name nor the fiche tells (the caller then takes
 *  every coloris). `coloris` = those of the écru; `coloriFiche` = ref_fini.IDcolori_ecru, 0 = none. */
export function colorisEcruDeBase(coloris: readonly { id: number; reference: string }[], coloriFiche: number): number[] {
  const nommes = coloris.filter((c) => c.id > 0 && c.reference.trim() === 'ecru').map((c) => c.id)
  if (nommes.length > 0) return nommes
  // A fiche pointing at another écru's coloris says nothing about this one.
  return coloriFiche > 0 && coloris.some((c) => c.id === coloriFiche) ? [coloriFiche] : []
}
