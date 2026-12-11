import cookerB3 from '../../assets/cooker-b3.svg?no-inline';
import './brand.css';

/** The enclosing link supplies the accessible name. */
export default function CookerMark() {
  return (
    <svg className="cooker-mark" width="76" height="66" viewBox="0 0 416 360" aria-hidden="true" focusable="false">
      <use href={`${cookerB3}#b3-lockup`} width="100%" height="100%" />
    </svg>
  );
}
