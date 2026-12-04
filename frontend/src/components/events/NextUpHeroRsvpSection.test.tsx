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
  fireEvent.click(screen.getByRole('button',{name:'Teddy Cranwell RSVP Going'}));
  expect(p.onChildRsvp).toHaveBeenCalledExactlyOnceWith('child-1','going');
  expect(p.onRsvp).not.toHaveBeenCalled();
});
it('switches from the primary child to another child without changing the parent response', () => {
  const p=props(); render(<NextUpHeroRsvpSection {...p} hasGuardianChildren childrenOnEvent={[{id:'a',name:'Teddy'},{id:'b',name:'Sam'}]}/>);
  fireEvent.click(screen.getByRole('button',{name:'Teddy RSVP Going'}));
  expect(p.onChildRsvp).toHaveBeenCalledExactlyOnceWith('a','going');
  fireEvent.click(screen.getByRole('combobox',{name:'RSVP for'}));
  fireEvent.click(screen.getByRole('option',{name:'Sam'}));
  fireEvent.click(screen.getByRole('button',{name:'Sam RSVP Maybe'}));
  expect(p.onChildRsvp).toHaveBeenLastCalledWith('b','maybe');
  expect(p.onRsvp).not.toHaveBeenCalled();
});
it('allows the parent to answer separately without changing the child response', () => {
  const p=props(); render(<NextUpHeroRsvpSection {...p} hasGuardianChildren childrenOnEvent={[{id:'a',name:'Teddy'}]}/>);
  fireEvent.click(screen.getByRole('combobox',{name:'RSVP for'}));
  fireEvent.click(screen.getByRole('option',{name:'Yourself (parent)'}));
  fireEvent.click(screen.getByRole('button',{name:'RSVP Going'}));
  expect(p.onRsvp).toHaveBeenCalledExactlyOnceWith('going');
  expect(p.onChildRsvp).not.toHaveBeenCalled();
});
it('keeps club-wide socials parent-first', () => {
  const p=props(); render(<NextUpHeroRsvpSection {...p} parentFirstEvent hasGuardianChildren childrenOnEvent={[{id:'a',name:'Teddy'}]}/>);
  fireEvent.click(screen.getByRole('button',{name:'RSVP Going'}));
  expect(p.onRsvp).toHaveBeenCalledExactlyOnceWith('going');
  expect(p.onChildRsvp).not.toHaveBeenCalled();
});
it('does not dispatch while a response is saving', () => {
  const p=props(); render(<NextUpHeroRsvpSection {...p} rsvpPending/>);
  fireEvent.click(screen.getByRole('button',{name:'RSVP Going'}));
  expect(p.onRsvp).not.toHaveBeenCalled();
});
it('does not send for a previously selected child removed from the event team', () => {
  const p=props(); const view=render(<NextUpHeroRsvpSection {...p} hasGuardianChildren childrenOnEvent={[{id:'a',name:'Teddy'},{id:'b',name:'Sam'}]}/>);
  fireEvent.click(screen.getByRole('combobox',{name:'RSVP for'}));
  fireEvent.click(screen.getByRole('option',{name:'Sam'}));
  view.rerender(<NextUpHeroRsvpSection {...p} hasGuardianChildren childrenOnEvent={[{id:'a',name:'Teddy'}]}/>);
  fireEvent.click(screen.getByRole('button',{name:'Teddy RSVP Going'}));
  expect(p.onChildRsvp).toHaveBeenCalledExactlyOnceWith('a','going');
});
