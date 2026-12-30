import React from "react";
import { Image, Platform, View } from "react-native";
import { OfficeSprite } from "./office-sprite";
import { OfficeCat } from "./office-cat";
import { deskMembers, spriteCount } from "./office-cast";
import { chair, monitor, sideMonitor, table0, table1, table2, table3 } from "./office-furniture";
import type { OfficeTeam } from "../shared/office-teams";

const tables = [table0, table1, table2, table3];
const pixels = Platform.OS === "web" ? { imageRendering: "pixelated" } : {};
const absolute = "absolute" as const;

export function Workstation({ team, cast, variant, x, plaque, scale, motion }: {
  team: OfficeTeam; cast: ReadonlyMap<string, number>; variant: number; x: number;
  plaque: number; scale: number; motion: boolean;
}) {
  const people = deskMembers(team);
  const n = people.length;
  // Keep the lead in the middle. Fan out larger groups across the same desk.
  const middle = Math.floor(n/2);
  const pitch = Math.min(84, 256/n);
  const seats = people.map(({ id, active }, i) => {
    const column = i === 0 ? middle : i <= middle ? i-1 : i;
    const offset = (column - (n-1)/2)*pitch;
    const size = Math.min(i ? 72 : 80, pitch*1.1);
    return { id, active, size, offset, index: cast.get(id)!, y: i ? 2+(i+variant)%3 : 0 };
  });
  function layer(left: number, top: number, width: number, height: number) {
    return { position: absolute, left: (left+140)*scale, top: top*scale, width: width*scale, height: height*scale };
  }
  return <View pointerEvents="none" style={{ position: absolute, left: (x-140)*scale, top: (plaque-108)*scale,
    width: 280*scale, height: 140*scale }}>
    {seats.map(({ id, offset, size }) =>
      <Image key={id} accessible={false} source={chair} resizeMode="stretch" fadeDuration={0}
        style={{ ...pixels, ...layer(offset-size*.45, 81-size*.6, size*.9, size) }} />)}
    <Image source={tables[variant%4]} accessible={false} resizeMode="stretch" fadeDuration={0}
      style={{ ...pixels, ...layer(-140, 47, 280, 90) }} />
    {seats.map(({ id, offset, size, index, active, y }) =>
      <View key={id} testID={"office-actor-"+index} style={{ ...layer(offset-size/2, 81+y-size, size, size), transform: [{ scaleX: offset > 0 ? -1 : 1 }] }}>
        <OfficeSprite index={index%spriteCount} size={size*scale} active={motion && active} />
        {index >= spriteCount && <View style={{ position: absolute, left: "64%", top: "17%",
          width: "18%", height: "12%", borderWidth: scale, borderColor: "#462631",
          backgroundColor: "hsl("+Math.floor(index/spriteCount)*71+",90%,68%)" }} />}
      </View>)}
    {seats.map(({ id, offset, size }, i) => {
      const w = Math.min(46, size*.68);
      return <Image key={id} accessible={false} source={i ? sideMonitor : monitor} resizeMode="stretch" fadeDuration={0}
        style={{ ...pixels, ...layer(offset-w/2+(i ? -Math.sign(offset)*w*.48 : 0), 93-w*.92, w, w*.92),
          transform: [{ scaleX: offset < 0 ? -1 : 1 }] }} />;
    })}
  </View>;
}

export function CatCorner({ x, y, scale, index, active }: {
  x: number; y: number; scale: number; index: number; active: boolean;
}) {
  const size = 74*scale;
  return <View pointerEvents="none" testID="office-cat" style={{ position: absolute, left: (x-56)*scale,
    top: (y-26)*scale, width: 112*scale, height: 56*scale, borderRadius: 50*scale,
    borderWidth: 3*scale, borderColor: "#52602b", backgroundColor: "#dabf75", padding: 2*scale }}>
    <View style={{ flex: 1, borderRadius: 45*scale, backgroundColor: index%2 ? "#628782" : "#88964c",
      borderWidth: 2*scale, borderColor: "#fce6a2" }} />
    <View style={{ position: absolute, bottom: 10*scale, alignSelf: "center" }}>
      <OfficeCat index={index} size={size} active={active} />
    </View>
  </View>;
}
