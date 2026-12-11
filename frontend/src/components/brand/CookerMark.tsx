import cookerB3 from '../../assets/cooker-b3.svg?no-inline';
import './brand.css';

/** The enclosing link or navigation button supplies the accessible name. */
export default function CookerMark({ hatOnly = false }: { hatOnly?: boolean }) {
  return (
    <svg className="cooker-mark" width={hatOnly ? 24 : 76} height={hatOnly ? 19 : 66} viewBox={hatOnly ? '0 0 416 320' : '0 0 416 360'} aria-hidden="true" focusable="false">
      <use href={`${cookerB3}#${hatOnly ? 'b3-hat' : 'b3-lockup'}`} width="100%" height="100%" />
    </svg>
  );
}
