/**
 * Small made-up digests in the shape UEFN generates, for the import tests. The module and
 * type names are invented; only the layout (module comments, qualifiers, specifiers, nesting)
 * follows UEFN's digest format. Folder names Verse/UnrealEngine/Fortnite are what UEFN uses.
 */
import * as fs from 'fs';
import * as path from 'path';

export const VERSE_DIGEST = `<#
Made-up test digest.
#>

Scene<public> := module:
    # Verse path: /Verse.org/Scene
    using {/Verse.org/Math}
    node<native><public> := class<concrete>:
        AddChildren<native><final><public>(Children:[]node):void

    (InNode:node).Move<native><public>(To:(/Verse.org/Math:)pose)<transacts>:void

    # Module import path: /Verse.org/Scene/Motion
    Motion<public> := module:
        motion_step<native><public> := class<final><concrete>:
            Pose<native><public>:(/Verse.org/Math:)pose = external {}
            Duration<native><public>:float = external {}

        hidden_thing<native><epic_internal> := class:

# Module import path: /Verse.org/Time
Time<public> := module:
    Wait<native><public>(Seconds:float)<suspends>:void

    tunable<public> := class<computes>(attribute):

    @deprecated
    OldWait<public>(Seconds:float)<suspends>:void = external {}

# Verse path: /Verse.org
# Module import path: /Verse.org/Verse
Verse<public> := module:
    Print<native><public>(Message:string)<transacts>:void

# Module import path: /Verse.org/Dice
Dice<public> := module:
    Roll<native><public>(Low:int, High:int)<transacts>:int

# Module import path: /Verse.org/Math
Math<public> := module:
    vec3<native><public> := struct<concrete><computes>:
        Left<native><public>:float = external {}
        Up<native><public>:float = external {}
        Forward<native><public>:float = external {}

    pose<native><public> := struct<concrete><computes>:
        Translation<native><public>:vec3 = external {}
        Scale<native><public>:vec3 = external {}
`;

export const UNREAL_DIGEST = `<#
Made-up test digest.
#>

# Verse path: /UnrealEngine.com
# Module import path: /UnrealEngine.com/Temporary
Temporary<public> := module:
    # Module import path: /UnrealEngine.com/Temporary/Math
    (/UnrealEngine.com/Temporary:)Math<public> := module:
        (/UnrealEngine.com/Temporary/Math:)vec3<native><public> := struct<concrete><computes>:
            X<native><public>:float = external {}
            Y<native><public>:float = external {}
            Z<native><public>:float = external {}

        (/UnrealEngine.com/Temporary/Math:)pose<native><public> := struct<concrete><computes>:
            Translation<native><public>:vec3 = external {}

    # Module import path: /UnrealEngine.com/Temporary/Logging
    (/UnrealEngine.com/Temporary:)Logging<public> := module:
        logger<native><public> := class:
            (/UnrealEngine.com/Temporary/Logging/logger:)Print<public>(Message:string):void = external {}
`;

export const FORTNITE_DIGEST = `<#
Made-up test digest.
#>

# Verse path: /Fortnite.com
using {/Verse.org/Native}
@available {MinUploadedAtFNVersion := 3720}
# Module import path: /Fortnite.com/Gadgets
(/Fortnite.com:)Gadgets<public> := module:
    using {/Verse.org/Scene}
    @available {MinUploadedAtFNVersion := 3720}
    base_gadget<native><public> := class<concrete>:
        OnBegin<public>()<suspends>:void = external {}

        GetPose<native><public>()<transacts>:int

        # Its own method, unrelated to the Move extension on node.
        Move<native><public>(Steps:int):void

    gadget_part<public> := class<concrete>(node):

    gadget_arm<public> := class<concrete>(gadget_part):

    (Gadget:base_gadget).(/Fortnite.com/Gadgets:)GetRoot<native><public>()<transacts><decides>:node

    button_gadget<public> := class<concrete><final>(base_gadget):

# Module import path: /Fortnite.com/Characters
(/Fortnite.com:)Characters<public> := module:
    GetPose<public>():int = external {}
`;

export const DIGESTS = [
    { name: 'Verse', text: VERSE_DIGEST, rootPath: '/Verse.org' },
    { name: 'UnrealEngine', text: UNREAL_DIGEST, rootPath: '/UnrealEngine.com' },
    { name: 'Fortnite', text: FORTNITE_DIGEST, rootPath: '/Fortnite.com' },
];

/**
 * Writes the digests into `dir/<Name>/<Name>.digest.verse` (UEFN's layout). With `build`, each gets a
 * `Generated from build:` header with that changelist. Returns `dir`.
 */
export function writeDigests(dir: string, build?: number): string {
    for (const d of DIGESTS) {
        fs.mkdirSync(path.join(dir, d.name), { recursive: true });
        const header = build === undefined ? '' : `<#\nGenerated from build: ++Fortnite+Release-1.0-CL-${build}\n#>\n`;
        fs.writeFileSync(path.join(dir, d.name, `${d.name}.digest.verse`), header + d.text);
    }
    return dir;
}

/** A made-up device file with one missing import (/Verse.org/Math, commented out) and one unused one. */
export const EXAMPLE_INPUT = `using { /Fortnite.com/Gadgets }
using { /UnrealEngine.com/Temporary/Logging }
using { /Verse.org/Dice }
using { /Verse.org/Scene }
using { /Verse.org/Time }
# using { /Verse.org/Math }

using { /Verse.org/Scene/Motion }

spinner := class(base_gadget):
    var Speed : float = 10.0

    OnBegin<override>()<suspends> : void =
        if (Root := GetRoot[]):
            loop:
                Wait(2.0)
                Index := Roll(0, 3)
                Child := node{}
                Target := pose{Translation := vec3{Left := 0.0, Up := 0.0, Forward := 2000.0}}
                Child.Move(Target)
                if (Step := motion_step{Duration := Speed}):
                Root.AddChildren(array{Child})
`;

export const EXAMPLE_EXPECTED = `using { /Fortnite.com/Gadgets }
using { /UnrealEngine.com/Temporary/Logging }
using { /Verse.org/Dice }
using { /Verse.org/Math }
using { /Verse.org/Scene }
using { /Verse.org/Time }

using { /Verse.org/Scene/Motion }

spinner := class(base_gadget):
    var Speed:float = 10.0

    OnBegin<override>()<suspends>:void =
        if (Root := GetRoot[]):
            loop:
                Wait(2.0)
                Index := Roll(0, 3)
                Child := node{}
                Target := pose{Translation := vec3{Left := 0.0, Up := 0.0, Forward := 2000.0}}
                Child.Move(Target)
                if (Step := motion_step{Duration := Speed}):
                Root.AddChildren(array{Child})
`;
