import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NextUpHeroRsvpSection } from './NextUpHeroRsvpSection';

afterEach(cleanup);
function props() {
  return { childrenOnEvent: [], childRsvpPending:false, childRsvps:[], currentStatus:null,
    guardianUnrespondedCount:0, hasGuardianChildren:false, heroDataReady:true, needsRsvp:true,
    onChildRsvp:vi.fn(), onRsvp:vi.fn(), onToggleParentRsvp:vi.fn(), parentFirstEvent:false,
    parentRsvpOpen:false, rsvpGroupNoun:'players', rsvpPending:false, rsvpSummaryTotalCount:0,
    rsvpOptions:([
      {status:'going',label:'Going'}, {status:'maybe',label:'Maybe'}, {status:'not_going',label:"Can't go"},
    ] as const).map(o=>({...o, icon:null, activeClass:'', inactiveHint:''})) };
}
it.each([['Going','going'],['Maybe','maybe'],["Can't go",'not_going']])('keeps the %s individual RSVP action', (label,status) => {
  const p=props(); render(<NextUpHeroRsvpSection {...p}/>);
  fireEvent.click(screen.getByRole('button',{name:`RSVP ${label}`}));
  expect(p.onRsvp).toHaveBeenCalledExactlyOnceWith(status);
});
it('preserves exact child scope without changing the parent response', () => {
  const p=props(); render(<NextUpHeroRsvpSection {...p} hasGuardianChildren childrenOnEvent={[{id:'child-1',name:'Teddy Cranwell'}]}/>);
  fireEvent.click(screen.getByRole('button',{name:'Teddy RSVP Going'}));
  expect(p.onChildRsvp).toHaveBeenCalledExactlyOnceWith('child-1','going');
  expect(p.onRsvp).not.toHaveBeenCalled();
});
it('preserves multiple-child and apply-to-all responses without repeating a selected answer', () => {
  const p=props(); render(<NextUpHeroRsvpSection {...p} hasGuardianChildren childrenOnEvent={[{id:'a',name:'Teddy'},{id:'b',name:'Sam'}]} childRsvps={[{child_id:'a',status:'going'}]}/>);
  fireEvent.click(screen.getByRole('button',{name:'Sam RSVP Maybe'}));
  expect(p.onChildRsvp).toHaveBeenCalledWith('b','maybe');
  p.onChildRsvp.mockClear();
  fireEvent.click(screen.getByRole('button',{name:'Apply Going to all children'}));
  expect(p.onChildRsvp).toHaveBeenCalledExactlyOnceWith('b','going');
});
it('does not dispatch while a response is saving', () => {
  const p=props(); render(<NextUpHeroRsvpSection {...p} rsvpPending/>);
  fireEvent.click(screen.getByRole('button',{name:'RSVP Going'}));
  expect(p.onRsvp).not.toHaveBeenCalled();
});