import { useState } from "react";
import { tint } from "../util.js";

/** A place photo, with a calm colour block when there is none or it fails to load. */
export default function Photo({ place, index = 0, width = 400, className = "" }) {
  const [failed, setFailed] = useState(false);
  const has = place && place.photo_count > index && !failed;
  return (
    <span className={`photo ${tint(place?.name || "x")} ${className}`}>
      {has && (
        <img src={`/api/places/${place.id}/photo?i=${index}&w=${width}`} alt="" loading="lazy" decoding="async"
          onError={() => setFailed(true)} />
      )}
    </span>
  );
}
